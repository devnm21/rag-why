import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embeddingVectorLiteral } from "../ingest/embeddings.js";
import { EXACT_DENSE_FALLBACK_THRESHOLD } from "./retrieval-constants.js";
import { createIntegrationTestContext, type IntegrationTestContext } from "../test/integration-context.js";
import { retrieveScopedChunks } from "./retrieval.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 60_000);

afterAll(async () => {
  await ctx.dispose();
}, 60_000);

function unitVector(index: number): number[] {
  const values = Array.from({ length: 1536 }, () => 0);
  values[index] = 1;
  return values;
}

async function insertUser(userId: string): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'U', $2, true, now(), now())`,
    [userId, `${userId}@example.com`],
  );
}

async function seedReadyDocument(input: {
  userId: string;
  documentId: string;
  versionId: string;
  title: string;
  chunks: Array<{
    chunkId?: string;
    chunkIndex: number;
    text: string;
    sourceExcerpt: string | null;
    embedding: number[] | null;
    location: object;
  }>;
}): Promise<Map<number, string>> {
  const indexToId = new Map<number, string>();
  await ctx.pool.query(
    `INSERT INTO documents (id, user_id, title, filename_stem)
     VALUES ($1, $2, $3, 'file')`,
    [input.documentId, input.userId, input.title],
  );
  await ctx.pool.query(
    `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
     VALUES ($1, $2, $3, 1, 'ready', 'ready', 'policy.txt')`,
    [input.versionId, input.documentId, input.userId],
  );
  await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
    input.versionId,
    input.documentId,
  ]);
  for (const chunk of input.chunks) {
    const chunkId = chunk.chunkId ?? randomUUID();
    indexToId.set(chunk.chunkIndex, chunkId);
    const embeddingSql =
      chunk.embedding === null ? "NULL" : `$9::vector`;
    const params: unknown[] = [
      chunkId,
      chunk.chunkIndex,
      input.versionId,
      input.documentId,
      input.userId,
      chunk.text,
      chunk.sourceExcerpt,
      JSON.stringify(chunk.location),
    ];
    if (chunk.embedding !== null) {
      params.push(embeddingVectorLiteral(chunk.embedding));
    }
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'verbatim', $8::jsonb, ${embeddingSql})`,
      params,
    );
  }
  return indexToId;
}

describe("retrieveScopedChunks shortlist options", () => {
  it("default call returns at most 8 hits without legRankings", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    const chunks: Array<{
      chunkIndex: number;
      text: string;
      sourceExcerpt: string;
      embedding: number[];
      location: object;
    }> = [];
    for (let i = 0; i < 12; i += 1) {
      chunks.push({
        chunkIndex: i,
        text: `chunk-${i} token`,
        sourceExcerpt: `chunk-${i} token`,
        embedding: unitVector(100 + i),
        location: { kind: "text", lineStart: i + 1, lineEnd: i + 1 },
      });
    }
    await seedReadyDocument({ userId: user, documentId: doc, versionId: ver, title: "Many", chunks });

    const result = await retrieveScopedChunks(
      user,
      [doc],
      { text: "token", embedding: unitVector(100) },
      ctx.db,
    );
    expect(result.hits.length).toBeLessThanOrEqual(8);
    expect(result.legRankings).toBeUndefined();
    expect(result.hits[0]?.marker).toBe(1);
  });

  it("rejects candidateLimit 51 and widens hits with marker 0 when limit is 50", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    const chunks: Array<{
      chunkIndex: number;
      text: string;
      sourceExcerpt: string;
      embedding: number[];
      location: object;
    }> = [];
    for (let i = 0; i < 30; i += 1) {
      chunks.push({
        chunkIndex: i,
        text: `widened-${i}`,
        sourceExcerpt: `widened-${i}`,
        embedding: unitVector(200 + i),
        location: { kind: "text", lineStart: i + 1, lineEnd: i + 1 },
      });
    }
    await seedReadyDocument({ userId: user, documentId: doc, versionId: ver, title: "Wide", chunks });

    await expect(
      retrieveScopedChunks(user, [doc], { text: "widened", embedding: unitVector(200) }, ctx.db, {
        candidateLimit: 51,
      }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_RETRIEVAL_QUERY" });

    const wide = await retrieveScopedChunks(
      user,
      [doc],
      { text: "widened", embedding: unitVector(200) },
      ctx.db,
      { candidateLimit: 50, includeLegRankings: true },
    );
    expect(wide.hits.length).toBeGreaterThan(8);
    expect(wide.hits.length).toBeLessThanOrEqual(50);
    expect(wide.hits.every((hit) => hit.marker === 0)).toBe(true);
    expect(wide.legRankings?.denseIds).toHaveLength(25);
    expect(wide.legRankings?.lexicalIds).toHaveLength(25);
  });

  it("includeLegRankings returns scoped leg ids and bounded citableEmbeddedCount", async () => {
    const owner = `user_${randomUUID()}`;
    const other = `user_${randomUUID()}`;
    await insertUser(owner);
    await insertUser(other);
    const doc = randomUUID();
    const v1 = randomUUID();
    const v2 = randomUUID();
    const otherDoc = randomUUID();
    const otherVer = randomUUID();
    const v1Chunk = randomUUID();
    const activeChunk = randomUUID();
    const nullExcerptChunk = randomUUID();
    const otherChunk = randomUUID();

    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Main', 'main')`,
      [doc, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $3, $4, 1, 'ready', 'ready', 'v1.txt'),
              ($2, $3, $4, 2, 'ready', 'ready', 'v2.txt')`,
      [v1, v2, doc, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, 0, $2, $5, $6, 'inactive v1 closer', 'inactive v1 closer', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $7::vector),
              ($3, 0, $4, $5, $6, 'active v2 body', 'active v2 body', 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $8::vector)`,
      [
        v1Chunk,
        v1,
        activeChunk,
        v2,
        doc,
        owner,
        embeddingVectorLiteral(unitVector(50)),
        embeddingVectorLiteral(unitVector(51)),
      ],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [v2, doc]);

    await seedReadyDocument({
      userId: other,
      documentId: otherDoc,
      versionId: otherVer,
      title: "Other tenant",
      chunks: [
        {
          chunkId: otherChunk,
          chunkIndex: 0,
          text: "other tenant leak",
          sourceExcerpt: "other tenant leak",
          embedding: unitVector(52),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, 1, $2, $3, $4, 'blank excerpt must not rank', NULL, 'verbatim', '{"kind":"text","lineStart":2,"lineEnd":2}'::jsonb, $5::vector)`,
      [nullExcerptChunk, v2, doc, owner, embeddingVectorLiteral(unitVector(53))],
    );

    const result = await retrieveScopedChunks(
      owner,
      [doc],
      { text: "inactive closer", embedding: unitVector(50) },
      ctx.db,
      { includeLegRankings: true },
    );
    expect(result.legRankings?.denseIds).not.toContain(v1Chunk);
    expect(result.legRankings?.lexicalIds).not.toContain(v1Chunk);
    expect(result.legRankings?.denseIds).not.toContain(nullExcerptChunk);
    expect(result.legRankings?.lexicalIds).not.toContain(nullExcerptChunk);
    expect(result.hits.some((hit) => hit.chunkId === nullExcerptChunk)).toBe(false);
    expect(result.legRankings?.denseIds).not.toContain(otherChunk);
    expect(result.legRankings?.lexicalIds).not.toContain(otherChunk);
    const allLeg = new Set([
      ...(result.legRankings?.denseIds ?? []),
      ...(result.legRankings?.lexicalIds ?? []),
    ]);
    expect(allLeg.has(v1Chunk)).toBe(false);
    expect(result.legRankings?.scope.documents).toEqual([
      { documentId: doc, versionId: v2, versionNumber: 2 },
    ]);
    expect(result.legRankings?.scope.citableEmbeddedCount).toBe(1);

    const overCapDoc = randomUUID();
    const overCapVer = randomUUID();
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Cap', 'cap')`,
      [overCapDoc, owner],
    );
    await ctx.pool.query(
      `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
       VALUES ($1, $2, $3, 1, 'ready', 'ready', 'cap.txt')`,
      [overCapVer, overCapDoc, owner],
    );
    await ctx.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
      overCapVer,
      overCapDoc,
    ]);
    const cap = EXACT_DENSE_FALLBACK_THRESHOLD + 2;
    for (let i = 0; i < cap; i += 1) {
      await ctx.pool.query(
        `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'verbatim', '{"kind":"text","lineStart":1,"lineEnd":1}'::jsonb, $8::vector)`,
        [
          randomUUID(),
          i,
          overCapVer,
          overCapDoc,
          owner,
          `cap-${i}`,
          `cap-${i}`,
          embeddingVectorLiteral(unitVector(300 + (i % 200))),
        ],
      );
    }
    const capped = await retrieveScopedChunks(
      owner,
      [overCapDoc],
      { text: "cap-0", embedding: unitVector(300) },
      ctx.db,
      { includeLegRankings: true },
    );
    expect(capped.legRankings?.scope.citableEmbeddedCount).toBe(EXACT_DENSE_FALLBACK_THRESHOLD + 1);
  });
});