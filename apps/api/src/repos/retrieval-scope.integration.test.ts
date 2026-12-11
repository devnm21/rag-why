import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embeddingVectorLiteral } from "../ingest/embeddings.js";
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
    embedding: number[];
    location: object;
  }>;
}): Promise<void> {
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
    await ctx.pool.query(
      `INSERT INTO document_chunks (id, chunk_index, version_id, document_id, user_id, text, source_excerpt, extraction_source, source_location, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'verbatim', $8::jsonb, $9::vector)`,
      [
        chunkId,
        chunk.chunkIndex,
        input.versionId,
        input.documentId,
        input.userId,
        chunk.text,
        chunk.sourceExcerpt,
        JSON.stringify(chunk.location),
        embeddingVectorLiteral(chunk.embedding),
      ],
    );
  }
}

describe("retrieveScopedChunks scope edges", () => {
  it("returns 404 when a missing id is mixed with an owned unready document", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    await ctx.pool.query(
      `INSERT INTO documents (id, user_id, title, filename_stem) VALUES ($1, $2, 'Hidden Unready', 'hidden')`,
      [doc, user],
    );
    let err: unknown;
    try {
      await retrieveScopedChunks(
        user,
        [doc, randomUUID()],
        { text: "q", embedding: unitVector(0) },
        ctx.db,
      );
    } catch (error) {
      err = error;
    }
    expect(err).toMatchObject({ status: 404, message: "Document not found" });
    expect(JSON.stringify(err)).not.toContain("Hidden Unready");
  });

  it("does not return another tenant chunk from the caller's document", async () => {
    const ownerA = `user_${randomUUID()}`;
    const ownerB = `user_${randomUUID()}`;
    await insertUser(ownerA);
    await insertUser(ownerB);
    const docA = randomUUID();
    const verA = randomUUID();
    const docB = randomUUID();
    const verB = randomUUID();
    const chunkA = randomUUID();
    const chunkB = randomUUID();
    await seedReadyDocument({
      userId: ownerA,
      documentId: docA,
      versionId: verA,
      title: "Owner A",
      chunks: [
        {
          chunkId: chunkA,
          chunkIndex: 0,
          text: "alpha policy",
          sourceExcerpt: "alpha excerpt",
          embedding: unitVector(40),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });
    await seedReadyDocument({
      userId: ownerB,
      documentId: docB,
      versionId: verB,
      title: "Owner B Secret",
      chunks: [
        {
          chunkId: chunkB,
          chunkIndex: 0,
          text: "beta secret",
          sourceExcerpt: "beta excerpt",
          embedding: unitVector(41),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
      ],
    });
    const result = await retrieveScopedChunks(
      ownerA,
      [docA],
      { text: "beta secret", embedding: unitVector(41) },
      ctx.db,
    );
    expect(result.hits.map((hit) => hit.chunkId)).toEqual([chunkA]);
    expect(JSON.stringify(result)).not.toContain("Owner B Secret");
    expect(JSON.stringify(result)).not.toContain("beta excerpt");
  });

  it("orders equal distance and lexical rank by chunk id", async () => {
    const user = `user_${randomUUID()}`;
    await insertUser(user);
    const doc = randomUUID();
    const ver = randomUUID();
    const low = "10000000-0000-4000-8000-000000000001";
    const high = "20000000-0000-4000-8000-000000000002";
    await seedReadyDocument({
      userId: user,
      documentId: doc,
      versionId: ver,
      title: "Ties",
      chunks: [
        {
          chunkId: high,
          chunkIndex: 0,
          text: "tie alpha token",
          sourceExcerpt: "tie alpha token",
          embedding: unitVector(50),
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
        },
        {
          chunkId: low,
          chunkIndex: 1,
          text: "tie alpha token",
          sourceExcerpt: "tie alpha token",
          embedding: unitVector(50),
          location: { kind: "text", lineStart: 2, lineEnd: 2 },
        },
      ],
    });
    const result = await retrieveScopedChunks(
      user,
      [doc],
      { text: "tie alpha", embedding: unitVector(50) },
      ctx.db,
    );
    expect(result.hits.map((hit) => hit.chunkId)).toEqual([low, high]);
    expect(result.hits.map((hit) => hit.marker)).toEqual([1, 2]);
  });
});