import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import type { Db } from "../../db/index.js";
import { EMBED_BATCH_SIZE, assertEmbeddingBatch, embeddingVectorLiteral } from "../../ingest/embeddings.js";
import { extractAndChunk } from "../../ingest/extract-and-chunk.js";
import type { IngestModelProvider } from "../../ingest/model-provider.js";
import type { ChatModels } from "../../rag/chat-models.js";
import { rankRetrievalCandidates } from "../../rag/rank.js";
import { CHAT_HIT_POOL_LIMIT, isExactHitPermutation, selectFinalHits, type PoolHit } from "../../rag/select-final-hits.js";
import { retrieveScopedChunks } from "../../repos/retrieval.js";
import { DATASET_DIR } from "../dataset/corpus.js";
import type { Corpus, Question } from "../dataset/schema.js";
import { EvalCache } from "./cache.js";
import type { LiveConfig } from "./config.js";
import type { RankedChunk } from "./span-match.js";

export type IngestStats = {
  chunks: number;
  visionChunks: number;
  perDocument: Record<string, { version: number; chunks: number; visionChunks: number }[]>;
};

/** Stable UUID from a seed, so retrieval tie-breaks (which sort by id) are identical on every run. */
export function deterministicUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = "89ab"[Number.parseInt(hex[16] ?? "0", 16) % 4] ?? "8";
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

type VersionInfo = { versionId: string; version: number };
type DocInfo = { documentId: string; versions: VersionInfo[]; latest: number };

export type World = {
  userId: string;
  docs: Map<string, DocInfo>;
  /** versionId to corpus identity, so retrieved hits map back to (document key, version). */
  versionIdentity: Map<string, { docKey: string; version: number }>;
  stats: IngestStats;
};

export type Models = {
  chat: ChatModels;
  ingest: IngestModelProvider;
  cache: EvalCache;
  deployments: { embedding: string; mini: string };
};

function formatFor(format: Corpus["documents"][number]["format"]): "pdf" | "markdown" | "text" | "csv" {
  return format;
}

async function embedTexts(texts: readonly string[], models: Models): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
    const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
    const key = EvalCache.key(["embed-doc-batch", models.deployments.embedding, ...batch]);
    const result = await models.cache.getOrCompute("embed-doc", key, async () => {
      const response = await models.ingest.embed({ texts: batch });
      return assertEmbeddingBatch(batch, response);
    });
    vectors.push(...result);
  }
  return vectors;
}

/** Ingests every corpus version through the real extractor and embedder into the disposable database. */
export async function buildWorld(
  pool: pg.Pool,
  corpus: Corpus,
  config: LiveConfig,
  models: Models,
): Promise<World> {
  const userId = `eval_user_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Eval', $2, true, now(), now())`,
    [userId, `${userId}@eval.local`],
  );

  const docs = new Map<string, DocInfo>();
  const versionIdentity = new Map<string, { docKey: string; version: number }>();
  const stats: IngestStats = { chunks: 0, visionChunks: 0, perDocument: {} };

  const vision = async (input: {
    pageNumber: number;
    reason: "table_structure" | "sparse_image";
    png: Uint8Array;
    inheritedHeaderCells: readonly string[] | null;
  }) => {
    const key = EvalCache.key([
      "vision",
      models.deployments.mini,
      input.reason,
      (input.inheritedHeaderCells ?? []).join("|"),
      input.png,
    ]);
    return models.cache.getOrCompute("vision", key, () =>
      models.ingest.extractPageImage({
        png: input.png,
        pageNumber: input.pageNumber,
        reason: input.reason,
        inheritedHeaderCells: input.inheritedHeaderCells,
      }),
    );
  };

  for (const doc of corpus.documents) {
    const documentId = deterministicUuid(`doc:${doc.key}`);
    const sorted = [...doc.versions].sort((a, b) => a.version - b.version);
    const latest = sorted[sorted.length - 1]?.version ?? 1;
    await pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, $3, $4)`,
      [documentId, userId, doc.title, doc.key],
    );
    const info: DocInfo = { documentId, versions: [], latest };
    docs.set(doc.key, info);
    stats.perDocument[doc.key] = [];

    for (const version of sorted) {
      const versionId = deterministicUuid(`version:${doc.key}:${version.version}`);
      const isLatest = version.version === latest;
      await pool.query(
        `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
         VALUES ($1, $2, $3, $4, $5, 'ready', $6)`,
        [versionId, documentId, userId, version.version, isLatest ? "ready" : "superseded", version.file],
      );
      info.versions.push({ versionId, version: version.version });
      versionIdentity.set(versionId, { docKey: doc.key, version: version.version });

      const bytes = readFileSync(path.join(DATASET_DIR, "docs", version.file));
      const extracted = await extractAndChunk({
        filename: version.file,
        bytes: new Uint8Array(bytes),
        format: formatFor(doc.format),
        vision: (input) => vision(input),
        chunking: config.chunking,
      });
      const texts = extracted.chunks.map((chunk) => chunk.retrievalText);
      const embeddings = await embedTexts(texts, models);

      for (let i = 0; i < extracted.chunks.length; i += 1) {
        const chunk = extracted.chunks[i];
        const embedding = embeddings[i];
        if (!chunk || !embedding) {
          continue;
        }
        await pool.query(
          `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::vector)`,
          [
            deterministicUuid(`chunk:${doc.key}:${version.version}:${chunk.chunkIndex}`),
            chunk.chunkIndex,
            versionId,
            documentId,
            userId,
            chunk.retrievalText,
            chunk.sourceExcerpt,
            chunk.extractionSource,
            JSON.stringify(chunk.location),
            embeddingVectorLiteral(embedding),
          ],
        );
      }
      const visionChunks = extracted.chunks.filter((c) => c.extractionSource === "vision_extracted").length;
      stats.chunks += extracted.chunks.length;
      stats.visionChunks += visionChunks;
      stats.perDocument[doc.key]?.push({
        version: version.version,
        chunks: extracted.chunks.length,
        visionChunks,
      });
    }
    await pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
      info.versions.find((v) => v.version === latest)?.versionId,
      documentId,
    ]);
  }
  return { userId, docs, versionIdentity, stats };
}

export type QuestionRankings = {
  dense: RankedChunk[];
  lexical: RankedChunk[];
  hybrid: RankedChunk[];
  reranked: RankedChunk[];
  rerankApplied: boolean;
  /** Why the rerank result was not used: provider error, or output that is not a full permutation. */
  rerankProblem: string | null;
  rerankPoolSize: number;
  retrievalMs: number;
};

export async function rankQuestion(
  question: Question,
  world: World,
  db: Db,
  config: LiveConfig,
  models: Models,
): Promise<QuestionRankings> {
  const documentIds = question.scope.map((key) => {
    const info = world.docs.get(key);
    if (!info) {
      throw new Error(`question ${question.id} scopes unknown document ${key}`);
    }
    return info.documentId;
  });

  const embedding = await models.cache.getOrCompute(
    "embed-query",
    EvalCache.key(["embed-query", models.deployments.embedding, question.question]),
    () => models.chat.embedQuery({ text: question.question }),
  );

  const t0 = performance.now();
  const wide = await retrieveScopedChunks(
    world.userId,
    documentIds,
    { text: question.question, embedding },
    db,
    { candidateLimit: CHAT_HIT_POOL_LIMIT, includeLegRankings: true },
  );
  const retrievalMs = performance.now() - t0;

  const toRanked = (hit: (typeof wide.hits)[number]): RankedChunk => {
    const identity = world.versionIdentity.get(hit.versionId);
    if (!identity) {
      throw new Error(`hit from unknown version ${hit.versionId}`);
    }
    return {
      chunkId: hit.chunkId,
      docKey: identity.docKey,
      version: identity.version,
      location: hit.location,
      extractionSource: hit.extractionSource,
      sourceExcerpt: hit.sourceExcerpt,
    };
  };
  const byId = new Map(wide.hits.map((hit) => [hit.chunkId, hit] as const));
  const ranked = (ids: readonly string[]): RankedChunk[] =>
    ids.flatMap((id) => {
      const hit = byId.get(id);
      return hit ? [toRanked(hit)] : [];
    });

  const denseIds = wide.legRankings?.denseIds ?? [];
  const lexicalIds = wide.legRankings?.lexicalIds ?? [];
  const fusedIds = rankRetrievalCandidates({ denseIds, lexicalIds, limit: CHAT_HIT_POOL_LIMIT }).map(
    (row) => row.chunkId,
  );

  // Rerank exactly as chat does: over the pool in RRF order, accepted only as a full permutation.
  const poolHits: PoolHit[] = wide.hits.map((hit) => ({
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
  }));

  let rerankedIds: string[] | null = null;
  let rerankProblem: string | null = null;
  if (config.rerank && poolHits.length > 0) {
    const candidates = poolHits.map((hit) => ({
      chunkId: hit.chunkId,
      label: hit.filename,
      excerpt: hit.sourceExcerpt,
    }));
    const key = EvalCache.key([
      "rerank",
      models.deployments.mini,
      question.question,
      ...candidates.map((c) => `${c.chunkId}:${c.excerpt}`),
    ]);
    // Malformed provider output is cached as a result so reruns reproduce it; transport errors are not cached.
    type RerankOutcome = { ids: string[] | null; problem: string | null };
    try {
      const outcome = await models.cache.getOrCompute<RerankOutcome>("rerank", key, async () => {
        try {
          return { ids: await models.chat.listwiseRerank({ queryText: question.question, candidates }), problem: null };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message === "Invalid rerank JSON") {
            return { ids: null, problem: `provider error: ${message}` };
          }
          throw error;
        }
      });
      rerankedIds = outcome.ids;
      rerankProblem = outcome.problem;
    } catch (error) {
      rerankedIds = null;
      rerankProblem = `provider error: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`;
    }
  }
  const finalEvidence = selectFinalHits(poolHits, rerankedIds, CHAT_HIT_POOL_LIMIT);
  const rerankedOrder = finalEvidence.map((e) => e.chunkId);
  const rerankApplied =
    rerankedIds !== null && isExactHitPermutation(rerankedIds, poolHits.map((hit) => hit.chunkId));
  if (config.rerank && rerankedIds !== null && !rerankApplied) {
    const pool = new Set(poolHits.map((hit) => hit.chunkId));
    const returned = new Set(rerankedIds);
    const unknown = rerankedIds.filter((id) => !pool.has(id)).length;
    rerankProblem = `not a full permutation: pool ${pool.size}, returned ${rerankedIds.length} (${returned.size} distinct, ${unknown} unknown)`;
  }

  return {
    dense: ranked(denseIds),
    lexical: ranked(lexicalIds),
    hybrid: ranked(fusedIds),
    reranked: ranked(rerankApplied ? rerankedOrder : fusedIds),
    rerankApplied,
    rerankProblem,
    rerankPoolSize: poolHits.length,
    retrievalMs,
  };
}

