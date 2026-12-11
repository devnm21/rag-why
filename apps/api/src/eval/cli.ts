import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";
import { createDb, createPool } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { embeddingVectorLiteral } from "../ingest/embeddings.js";
import { rankRetrievalCandidates } from "../rag/rank.js";
import { releaseAnswerDraft, type EvidenceCandidate } from "../rag/evidence-gate.js";
import { retrieveScopedChunks, type ScopedRetrievalHit } from "../repos/retrieval.js";
import {
  assertEvalDatabaseName,
  connectAdminPool,
  dropEvalDatabase,
} from "./admin-connection.js";
import { deterministicEmbedding } from "./deterministic-embedding.js";

const expectationsSchema = z.object({
  retrievalCases: z.array(
    z.object({
      id: z.string(),
      queryText: z.string(),
      queryEmbeddingKey: z.string(),
      scopeDocumentKeys: z.array(z.string()),
      goldChunkKeys: z.array(z.string()),
      forbiddenChunkKeys: z.array(z.string()).optional(),
      modes: z.object({
        hybrid: z.enum(["core", "descriptive"]),
        dense: z.enum(["core", "descriptive"]),
        lexical: z.enum(["core", "descriptive"]),
        rerank: z.enum(["core", "descriptive"]),
      }),
    }),
  ),
  groundingCases: z.array(
    z.union([
      z.object({
        id: z.string(),
        retrievalCaseId: z.string(),
        draftFixture: z.string(),
        expectedStatus: z.enum(["answered", "abstained", "conflict"]),
        expectedValue: z.string().optional(),
        expectedChunkKey: z.string().optional(),
        expectedChunkKeys: z.array(z.string()).optional(),
        forbiddenChunkKeys: z.array(z.string()).optional(),
      }),
      z.object({
        id: z.string(),
        queryText: z.string(),
        queryEmbeddingKey: z.string(),
        scopeDocumentKeys: z.array(z.string()),
        rerankGoldChunkKeys: z.array(z.string()),
        draftFixture: z.string(),
        expectedStatus: z.literal("conflict"),
        expectedChunkKeys: z.array(z.string()),
      }),
    ]),
  ),
});

type Expectations = z.infer<typeof expectationsSchema>;

type IdMap = Map<string, string>;

function databaseUrlWithName(adminConnectionString: string, dbName: string): string {
  const parsed = new URL(adminConnectionString);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

function recallAt8(rankedIds: readonly string[], goldIds: readonly string[]): number {
  if (goldIds.length === 0) {
    return Number.NaN;
  }
  const top8 = new Set(rankedIds.slice(0, 8));
  const hits = goldIds.filter((id) => top8.has(id)).length;
  return hits / goldIds.length;
}

function mrrScore(rankedIds: readonly string[], goldIds: readonly string[]): number {
  if (goldIds.length === 0) {
    return Number.NaN;
  }
  let best = 0;
  for (const gold of goldIds) {
    const rank = rankedIds.indexOf(gold);
    if (rank >= 0) {
      best = Math.max(best, 1 / (rank + 1));
    }
  }
  return best;
}

function mean(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[index] ?? 0;
}

function oracleRerankIds(poolIds: readonly string[], goldIds: readonly string[]): string[] {
  const poolSet = new Set(poolIds);
  const goldFirst = goldIds.filter((id) => poolSet.has(id));
  const rest = poolIds.filter((id) => !goldFirst.includes(id));
  return [...goldFirst, ...rest];
}

function hitToCandidate(hit: ScopedRetrievalHit, marker: number): EvidenceCandidate {
  return {
    marker,
    chunkId: hit.chunkId,
    documentId: hit.documentId,
    versionId: hit.versionId,
    versionNumber: hit.versionNumber,
    filename: hit.originalFilename,
    title: hit.title,
    location: hit.location,
    extractionSource: hit.extractionSource,
    sourceExcerpt: hit.sourceExcerpt,
    retrievalText: hit.retrievalText,
  };
}

async function seedEvalWorld(pool: pg.Pool, userId: string, otherUserId: string, ids: IdMap): Promise<void> {
  const set = (key: string, value: string) => ids.set(key, value);

  const docId = randomUUID();
  const docCsv = randomUUID();
  const docPipe = randomUUID();
  const docVersioned = randomUUID();
  const docConflictA = randomUUID();
  const docConflictB = randomUUID();
  const otherDoc = randomUUID();

  set("doc_id", docId);
  set("doc_csv", docCsv);
  set("doc_pipe", docPipe);
  set("doc_versioned", docVersioned);
  set("doc_conflict_a", docConflictA);
  set("doc_conflict_b", docConflictB);
  set("other_doc", otherDoc);

  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Eval', $2, true, now(), now()),
            ($3, 'Other', $4, true, now(), now())`,
    [userId, `${userId}@eval.local`, otherUserId, `${otherUserId}@eval.local`],
  );

  async function readyDoc(
    documentId: string,
    title: string,
    versionId: string,
    versionNumber: number,
    ownerId: string,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, $3, $4)`,
      [documentId, ownerId, title, "eval"],
    );
    await pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $2, $3, $4, 'ready', 'ready', $5)`,
      [versionId, documentId, ownerId, versionNumber, `${title}.txt`],
    );
    await pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [versionId, documentId]);
  }

  const verId = randomUUID();
  const verCsv = randomUUID();
  const verPipe = randomUUID();
  const verV1 = randomUUID();
  const verV2 = randomUUID();
  const verConflictA = randomUUID();
  const verConflictB = randomUUID();
  const otherVer = randomUUID();

  set("ver_id", verId);
  set("ver_csv", verCsv);
  set("ver_pipe", verPipe);
  set("ver_v1", verV1);
  set("ver_v2", verV2);
  set("ver_conflict_a", verConflictA);
  set("ver_conflict_b", verConflictB);

  await readyDoc(docId, "Identifier Doc", verId, 1, userId);
  await readyDoc(docCsv, "CSV Export", verCsv, 1, userId);
  await readyDoc(docPipe, "Fee Table", verPipe, 1, userId);
  await readyDoc(docConflictA, "Limit A", verConflictA, 1, userId);
  await readyDoc(docConflictB, "Limit B", verConflictB, 1, userId);
  await readyDoc(otherDoc, "Other Tenant", otherVer, 1, otherUserId);

  await pool.query(
    `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Versioned', 'ver')`,
    [docVersioned, userId],
  );
  await pool.query(
    `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
     VALUES ($1, $3, $4, 1, 'ready', 'ready', 'v1.txt'),
            ($2, $3, $4, 2, 'ready', 'ready', 'v2.txt')`,
    [verV1, verV2, docVersioned, userId],
  );
  await pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [verV2, docVersioned]);

  const chunkIdToken = randomUUID();
  const chunkCsvHeader = randomUUID();
  const chunkCsvBody = randomUUID();
  const chunkPipeHeader = randomUUID();
  const chunkPipeBody = randomUUID();
  const chunkV1 = randomUUID();
  const chunkV2 = randomUUID();
  const chunkConflictA = randomUUID();
  const chunkConflictB = randomUUID();
  const otherChunk = randomUUID();

  set("chunk_id_token", chunkIdToken);
  set("chunk_csv_header", chunkCsvHeader);
  set("chunk_csv_body", chunkCsvBody);
  set("chunk_pipe_header", chunkPipeHeader);
  set("chunk_pipe_body", chunkPipeBody);
  set("chunk_v1_policy", chunkV1);
  set("chunk_v2_policy", chunkV2);
  set("chunk_conflict_a", chunkConflictA);
  set("chunk_conflict_b", chunkConflictB);
  set("other_chunk", otherChunk);

  async function insertChunk(input: {
    chunkId: string;
    chunkIndex: number;
    documentId: string;
    versionId: string;
    ownerId: string;
    text: string;
    sourceExcerpt: string;
    embeddingKey: string;
    location: object;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'verbatim', $8::jsonb, $9::vector)`,
      [
        input.chunkId,
        input.chunkIndex,
        input.versionId,
        input.documentId,
        input.ownerId,
        input.text,
        input.sourceExcerpt,
        JSON.stringify(input.location),
        embeddingVectorLiteral(deterministicEmbedding(input.embeddingKey)),
      ],
    );
  }

  await insertChunk({
    chunkId: chunkIdToken,
    chunkIndex: 0,
    documentId: docId,
    versionId: verId,
    ownerId: userId,
    text: "Columns: id,status\nZXQ4419 approved",
    sourceExcerpt: "ZXQ4419 approved",
    embeddingKey: "emb_id_token",
    location: { kind: "text", lineStart: 2, lineEnd: 2 },
  });

  for (let i = 1; i <= 6; i += 1) {
    const filler = randomUUID();
    set(`chunk_filler_${i}`, filler);
    await insertChunk({
      chunkId: filler,
      chunkIndex: i,
      documentId: docId,
      versionId: verId,
      ownerId: userId,
      text: `filler noise ${i}`,
      sourceExcerpt: `filler noise ${i}`,
      embeddingKey: `emb_filler_${i}`,
      location: { kind: "text", lineStart: 10 + i, lineEnd: 10 + i },
    });
  }

  await insertChunk({
    chunkId: chunkCsvHeader,
    chunkIndex: 0,
    documentId: docCsv,
    versionId: verCsv,
    ownerId: userId,
    text: "name,status",
    sourceExcerpt: "name,status",
    embeddingKey: "emb_csv_header",
    location: { kind: "csv", rowStart: 1, rowEnd: 1 },
  });
  await insertChunk({
    chunkId: chunkCsvBody,
    chunkIndex: 1,
    documentId: docCsv,
    versionId: verCsv,
    ownerId: userId,
    text: 'Columns: name,status\n"ACME,9",approved',
    sourceExcerpt: '"ACME,9",approved',
    embeddingKey: "emb_csv_body",
    location: { kind: "csv", rowStart: 2, rowEnd: 2 },
  });

  await insertChunk({
    chunkId: chunkPipeHeader,
    chunkIndex: 0,
    documentId: docPipe,
    versionId: verPipe,
    ownerId: userId,
    text: "| Service | Fee |\n| --- | --- |",
    sourceExcerpt: "| Service | Fee |\n| --- | --- |",
    embeddingKey: "emb_pipe_header",
    location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
  });
  await insertChunk({
    chunkId: chunkPipeBody,
    chunkIndex: 1,
    documentId: docPipe,
    versionId: verPipe,
    ownerId: userId,
    text: "| Service | Fee |\n| --- | --- |\n| SERVICE-7 | 42 USD |",
    sourceExcerpt: "| SERVICE-7 | 42 USD |",
    embeddingKey: "emb_pipe_body",
    location: { kind: "pdf", pageStart: 2, pageEnd: 2 },
  });

  await insertChunk({
    chunkId: chunkV1,
    chunkIndex: 0,
    documentId: docVersioned,
    versionId: verV1,
    ownerId: userId,
    text: "policy ceiling 42 v1 closer",
    sourceExcerpt: "policy ceiling 42",
    embeddingKey: "emb_v1_policy",
    location: { kind: "text", lineStart: 1, lineEnd: 1 },
  });
  await insertChunk({
    chunkId: chunkV2,
    chunkIndex: 0,
    documentId: docVersioned,
    versionId: verV2,
    ownerId: userId,
    text: "policy ceiling 99 active",
    sourceExcerpt: "policy ceiling 99",
    embeddingKey: "emb_v2_policy",
    location: { kind: "text", lineStart: 1, lineEnd: 1 },
  });

  await insertChunk({
    chunkId: chunkConflictA,
    chunkIndex: 0,
    documentId: docConflictA,
    versionId: verConflictA,
    ownerId: userId,
    text: "Annual limit is 10000 USD",
    sourceExcerpt: "Annual limit is 10000 USD",
    embeddingKey: "emb_conflict_a",
    location: { kind: "text", lineStart: 1, lineEnd: 1 },
  });
  await insertChunk({
    chunkId: chunkConflictB,
    chunkIndex: 0,
    documentId: docConflictB,
    versionId: verConflictB,
    ownerId: userId,
    text: "Annual limit is 25000 USD",
    sourceExcerpt: "Annual limit is 25000 USD",
    embeddingKey: "emb_conflict_b",
    location: { kind: "text", lineStart: 1, lineEnd: 1 },
  });

  await insertChunk({
    chunkId: otherChunk,
    chunkIndex: 0,
    documentId: otherDoc,
    versionId: otherVer,
    ownerId: otherUserId,
    text: "ZXQ4419 other tenant leak",
    sourceExcerpt: "ZXQ4419 other tenant leak",
    embeddingKey: "emb_other_leak",
    location: { kind: "text", lineStart: 1, lineEnd: 1 },
  });
}

async function main(): Promise<void> {
  const evalDir = join(dirname(fileURLToPath(import.meta.url)), "../../eval");
  const expectations = expectationsSchema.parse(
    JSON.parse(readFileSync(join(evalDir, "eval-expectations.json"), "utf8")),
  ) satisfies Expectations;

  const admin = await connectAdminPool();
  const dbName = `rag_why_eval_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  assertEvalDatabaseName(dbName);

  let appPool: pg.Pool | undefined;
  let cleanupOk = false;
  const failures: string[] = [];

  try {
    await admin.pool.query(`CREATE DATABASE "${dbName}"`);
    const databaseUrl = databaseUrlWithName(admin.connectionString, dbName);
    await runMigrations(databaseUrl);

    appPool = createPool(databaseUrl);
    const db = createDb(appPool);
    const userId = `eval_user_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const otherUserId = `eval_other_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const ids: IdMap = new Map();
    await seedEvalWorld(appPool, userId, otherUserId, ids);

    const denseRecall: number[] = [];
    const denseMrr: number[] = [];
    const lexicalRecall: number[] = [];
    const lexicalMrr: number[] = [];
    const hybridRecall: number[] = [];
    const hybridMrr: number[] = [];
    const rerankRecall: number[] = [];
    const rerankMrr: number[] = [];
    const latenciesMs: number[] = [];

    const resolveKeys = (keys: readonly string[]) => keys.map((key) => ids.get(key) ?? key);

    for (const evalCase of expectations.retrievalCases) {
      const documentIds = resolveKeys(evalCase.scopeDocumentKeys);
      const goldIds = resolveKeys(evalCase.goldChunkKeys);
      const query = {
        text: evalCase.queryText,
        embedding: deterministicEmbedding(evalCase.queryEmbeddingKey),
      };

      const t0 = performance.now();
      const wide = await retrieveScopedChunks(userId, documentIds, query, db, {
        candidateLimit: 50,
        includeLegRankings: true,
      });
      const t1 = performance.now();
      latenciesMs.push(t1 - t0);

      const hybrid = await retrieveScopedChunks(userId, documentIds, query, db);
      const hybridIds = hybrid.hits.map((hit) => hit.chunkId);

      const denseIds = wide.legRankings?.denseIds ?? [];
      const lexicalIds = wide.legRankings?.lexicalIds ?? [];
      const denseRanked = rankRetrievalCandidates({ denseIds, lexicalIds: [], limit: 8 }).map(
        (row) => row.chunkId,
      );
      const lexicalRanked = rankRetrievalCandidates({ denseIds: [], lexicalIds, limit: 8 }).map(
        (row) => row.chunkId,
      );
      const fusedPool = rankRetrievalCandidates({ denseIds, lexicalIds, limit: 50 }).map(
        (row) => row.chunkId,
      );
      const rerankedIds = oracleRerankIds(fusedPool, goldIds);
      const rerankRanked = rankRetrievalCandidates({
        denseIds,
        lexicalIds,
        rerankedIds,
        limit: 8,
      }).map((row) => row.chunkId);

      if (goldIds.length > 0) {
        denseRecall.push(recallAt8(denseRanked, goldIds));
        denseMrr.push(mrrScore(denseRanked, goldIds));
        lexicalRecall.push(recallAt8(lexicalRanked, goldIds));
        lexicalMrr.push(mrrScore(lexicalRanked, goldIds));
        hybridRecall.push(recallAt8(hybridIds, goldIds));
        hybridMrr.push(mrrScore(hybridIds, goldIds));
        rerankRecall.push(recallAt8(rerankRanked, goldIds));
        rerankMrr.push(mrrScore(rerankRanked, goldIds));
      }

      const forbidden = resolveKeys(evalCase.forbiddenChunkKeys ?? []);
      for (const mode of ["hybrid", "rerank"] as const) {
        const ranked = mode === "hybrid" ? hybridIds : rerankRanked;
        for (const bad of forbidden) {
          if (ranked.includes(bad)) {
            failures.push(`${evalCase.id}:${mode} included forbidden chunk ${bad}`);
          }
        }
      }

      const assertMode = (mode: keyof typeof evalCase.modes, ranked: string[]) => {
        const tier = evalCase.modes[mode];
        if (tier !== "core" || goldIds.length === 0) {
          return;
        }
        const hit = goldIds.some((gold) => ranked.slice(0, 8).includes(gold));
        if (!hit) {
          failures.push(`${evalCase.id}:${mode} core miss`);
        }
      };
      assertMode("hybrid", hybridIds);
      assertMode("dense", denseRanked);
      assertMode("lexical", lexicalRanked);
      assertMode("rerank", rerankRanked);
    }

    console.log("[eval] rerank and draft text are oracle fixtures, not model output.");

    for (const ground of expectations.groundingCases) {
      let documentIds: string[];
      let queryText: string;
      let queryEmbeddingKey: string;
      let goldKeys: string[];

      if ("retrievalCaseId" in ground) {
        const linked = expectations.retrievalCases.find((row) => row.id === ground.retrievalCaseId);
        if (!linked) {
          failures.push(`${ground.id}: missing retrieval case ${ground.retrievalCaseId}`);
          continue;
        }
        documentIds = resolveKeys(linked.scopeDocumentKeys);
        queryText = linked.queryText;
        queryEmbeddingKey = linked.queryEmbeddingKey;
        if (ground.expectedChunkKeys) {
          goldKeys = ground.expectedChunkKeys;
        } else if (ground.expectedChunkKey) {
          goldKeys = [ground.expectedChunkKey];
        } else {
          goldKeys = linked.goldChunkKeys;
        }
      } else {
        documentIds = resolveKeys(ground.scopeDocumentKeys);
        queryText = ground.queryText;
        queryEmbeddingKey = ground.queryEmbeddingKey;
        goldKeys = ground.rerankGoldChunkKeys;
      }

      const goldIds = resolveKeys(goldKeys);
      const wide = await retrieveScopedChunks(
        userId,
        documentIds,
        { text: queryText, embedding: deterministicEmbedding(queryEmbeddingKey) },
        db,
        { candidateLimit: 50, includeLegRankings: true },
      );
      const denseIds = wide.legRankings?.denseIds ?? [];
      const lexicalIds = wide.legRankings?.lexicalIds ?? [];
      const fusedPool = rankRetrievalCandidates({ denseIds, lexicalIds, limit: 50 }).map(
        (row) => row.chunkId,
      );
      const rerankedIds = oracleRerankIds(fusedPool, goldIds);
      const ranked = rankRetrievalCandidates({
        denseIds,
        lexicalIds,
        rerankedIds,
        limit: 8,
      });
      const hybridHits = await retrieveScopedChunks(
        userId,
        documentIds,
        { text: queryText, embedding: deterministicEmbedding(queryEmbeddingKey) },
        db,
      );
      const hitsById = new Map([
        ...wide.hits.map((hit) => [hit.chunkId, hit] as const),
        ...hybridHits.hits.map((hit) => [hit.chunkId, hit] as const),
      ]);
      const candidates: EvidenceCandidate[] = [];
      for (const row of ranked) {
        const hit = hitsById.get(row.chunkId);
        if (!hit) {
          failures.push(`${ground.id}: missing hit for ranked chunk`);
          continue;
        }
        candidates.push(hitToCandidate(hit, row.marker));
      }
      if (candidates.length === 0) {
        failures.push(`${ground.id}: no evidence candidates`);
        continue;
      }

      const released = releaseAnswerDraft(ground.draftFixture, candidates, {
        headerSources: wide.headerSources,
      });

      if (ground.expectedStatus === "answered") {
        if (released.status !== "answered") {
          failures.push(`${ground.id}: expected answered got ${released.status}`);
          continue;
        }
        const expectedChunkId = ground.expectedChunkKey ? ids.get(ground.expectedChunkKey) : undefined;
        const citation = released.citations.find((row) => row.marker === 1);
        if (!citation) {
          failures.push(`${ground.id}: missing marker 1 citation`);
          continue;
        }
        const quote = citation.verbatimQuote ?? "";
        if (ground.expectedValue && !quote.includes(ground.expectedValue)) {
          failures.push(`${ground.id}: expected value ${ground.expectedValue} not in quote`);
        }
        if (expectedChunkId) {
          const linkedHit = hitsById.get(expectedChunkId);
          if (!linkedHit) {
            failures.push(`${ground.id}: expected chunk was not retrieved`);
          } else if (
            citation.documentId !== linkedHit.documentId ||
            citation.versionId !== linkedHit.versionId ||
            citation.versionNumber !== linkedHit.versionNumber ||
            JSON.stringify(citation.location) !== JSON.stringify(linkedHit.location) ||
            quote !== linkedHit.sourceExcerpt
          ) {
            failures.push(`${ground.id}: citation identity does not match expected chunk`);
          }
        }
      } else if (ground.expectedStatus === "abstained") {
        if (released.status !== "abstained") {
          failures.push(`${ground.id}: expected abstained got ${released.status}`);
        }
      } else if (ground.expectedStatus === "conflict") {
        if (released.status !== "conflict_flagged") {
          failures.push(`${ground.id}: expected conflict got ${released.status}`);
        } else if (released.citations.length !== 2) {
          failures.push(`${ground.id}: expected two conflict citations`);
        } else {
          for (const key of ground.expectedChunkKeys ?? []) {
            const expectedId = ids.get(key);
            const linkedHit = expectedId ? hitsById.get(expectedId) : undefined;
            const matched = linkedHit
              ? released.citations.find(
                  (row) =>
                    row.documentId === linkedHit.documentId &&
                    row.versionId === linkedHit.versionId &&
                    row.versionNumber === linkedHit.versionNumber &&
                    row.verbatimQuote === linkedHit.sourceExcerpt &&
                    JSON.stringify(row.location) === JSON.stringify(linkedHit.location),
                )
              : undefined;
            if (!matched) {
              failures.push(`${ground.id}: missing citation for ${key}`);
            }
          }
        }
      }

      const forbidden = resolveKeys(
        "forbiddenChunkKeys" in ground ? (ground.forbiddenChunkKeys ?? []) : [],
      );
      for (const bad of forbidden) {
        if (released.citations.some((row) => candidates.find((c) => c.marker === row.marker)?.chunkId === bad)) {
          failures.push(`${ground.id}: forbidden chunk cited`);
        }
        if (candidates.some((c) => c.chunkId === bad)) {
          failures.push(`${ground.id}: forbidden chunk in candidates`);
        }
      }
    }

    const sortedLatency = [...latenciesMs].sort((a, b) => a - b);
    console.log(
      `recall@8 dense=${mean(denseRecall).toFixed(3)} lexical=${mean(lexicalRecall).toFixed(3)} hybrid_rrf=${mean(hybridRecall).toFixed(3)} fixture_rerank=${mean(rerankRecall).toFixed(3)} (denominator: cases with gold; unsupported has no gold)`,
    );
    console.log(
      `MRR dense=${mean(denseMrr).toFixed(3)} lexical=${mean(lexicalMrr).toFixed(3)} hybrid_rrf=${mean(hybridMrr).toFixed(3)} fixture_rerank=${mean(rerankMrr).toFixed(3)}`,
    );
    console.log(
      `retrieveScopedChunks latency_ms min=${percentile(sortedLatency, 0).toFixed(1)} median=${percentile(sortedLatency, 0.5).toFixed(1)} max=${percentile(sortedLatency, 1).toFixed(1)}`,
    );
    console.log(
      `grounding outcomes: ${failures.length === 0 ? "all gates satisfied in run" : failures.join("; ")}`,
    );

    if (failures.length > 0) {
      console.log(`FAIL ${failures.join(" | ")}`);
      process.exitCode = 1;
    } else {
      console.log("PASS eval retrieval and grounding");
    }
  } catch (error) {
    console.error("[eval] run failed", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    if (appPool) {
      await appPool.end().catch(() => undefined);
    }
    try {
      await dropEvalDatabase(admin.pool, dbName);
      cleanupOk = true;
    } catch (error) {
      cleanupOk = false;
      console.error("[eval] cleanup failed", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
    await admin.pool.end().catch(() => undefined);
    if (!cleanupOk) {
      process.exitCode = 1;
    }
  }
}

main().catch((error) => {
  console.error("[eval] fatal", error instanceof Error ? error.message : error);
  process.exit(1);
});