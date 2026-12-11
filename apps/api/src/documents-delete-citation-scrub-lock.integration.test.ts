import { randomUUID } from "node:crypto";
import pg from "pg";
import { CitationSnapshotSchema } from "@rag/shared";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blobDeletionJobs, documents, messages } from "./db/domain-schema.js";
import {
  authedAgent,
  markVersionReady,
  uploadNew,
} from "./test/documents-helpers.js";
import { signUp } from "./test/auth-helpers.js";
import { minimalPdfBuffer } from "./test/pdf-fixtures.js";
import { createIntegrationTestContext, TEST_ORIGIN, type IntegrationTestContext } from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function countOtherSessionsWaitingOnLock(pool: pg.Pool): Promise<number> {
  const result = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM pg_stat_activity
     WHERE datname = current_database()
       AND pid <> pg_backend_pid()
       AND state = 'active'
       AND wait_event_type = 'Lock'`,
  );
  return result.rows[0]?.n ?? 0;
}

async function dumpPgStatActivity(pool: pg.Pool): Promise<unknown[]> {
  const result = await pool.query(
    `SELECT pid, usename, state, wait_event_type, wait_event, left(query, 120) AS query
     FROM pg_stat_activity
     WHERE datname = current_database()
     ORDER BY pid`,
  );
  return result.rows;
}

function activeCitation(input: {
  marker: number;
  documentId: string;
  versionId: string;
  filename: string;
  title: string;
  location: Record<string, unknown>;
  extractionSource: "verbatim" | "vision_extracted";
  verbatimQuote: string;
}) {
  return {
    sourceDeleted: false as const,
    versionNumber: 1,
    ...input,
  };
}

describe("delete citation scrub locking", () => {
  it("serializes concurrent scrubs on a shared message under row locks", async () => {
    const agent = await authedAgent(ctx);
    const docA = await uploadNew(agent, "doc-a-lock.pdf", minimalPdfBuffer("quote-a1"));
    const docB = await uploadNew(agent, "doc-b-lock.pdf", minimalPdfBuffer("quote-b"));
    const docC = await uploadNew(agent, "doc-c-lock.pdf", minimalPdfBuffer("quote-c"));
    const docAId = docA.body.document.id as string;
    const docBId = docB.body.document.id as string;
    const docCId = docC.body.document.id as string;
    const verAId = docA.body.document.latestVersion.id as string;
    const verBId = docB.body.document.latestVersion.id as string;
    const verCId = docC.body.document.latestVersion.id as string;
    await markVersionReady(ctx, docAId, verAId, true);
    await markVersionReady(ctx, docBId, verBId, true);
    await markVersionReady(ctx, docCId, verCId, true);

    const session = await agent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const ownerId = session.body.user.id as string;
    const convId = randomUUID();
    await ctx.pool.query(`INSERT INTO conversations (id, user_id, title) VALUES ($1,$2,'shared')`, [
      convId,
      ownerId,
    ]);

    const answerText = "Grounded answer with four citations in fixed order.";
    const citationA1 = activeCitation({
      marker: 1,
      documentId: docAId,
      versionId: verAId,
      filename: "doc-a-lock.pdf",
      title: "doc-a-lock",
      location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
      extractionSource: "verbatim",
      verbatimQuote: "quote-a1",
    });
    const citationB = activeCitation({
      marker: 2,
      documentId: docBId,
      versionId: verBId,
      filename: "doc-b-lock.pdf",
      title: "doc-b-lock",
      location: { kind: "pdf", pageStart: 2, pageEnd: 2 },
      extractionSource: "vision_extracted",
      verbatimQuote: "quote-b",
    });
    const citationA2 = activeCitation({
      marker: 3,
      documentId: docAId,
      versionId: verAId,
      filename: "doc-a-lock.pdf",
      title: "doc-a-lock",
      location: { kind: "pdf", pageStart: 3, pageEnd: 3 },
      extractionSource: "verbatim",
      verbatimQuote: "quote-a2",
    });
    const citationC = activeCitation({
      marker: 4,
      documentId: docCId,
      versionId: verCId,
      filename: "doc-c-lock.pdf",
      title: "doc-c-lock",
      location: { kind: "pdf", pageStart: 4, pageEnd: 4 },
      extractionSource: "vision_extracted",
      verbatimQuote: "quote-c",
    });
    const msgId = randomUUID();
    await ctx.pool.query(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations) VALUES ($1,$2,$3,'assistant',$4, $5::jsonb)`,
      [msgId, convId, ownerId, answerText, JSON.stringify([citationA1, citationB, citationA2, citationC])],
    );

    const otherAgent = request.agent(ctx.app);
    await signUp(otherAgent, `${randomUUID()}@example.com`);
    const otherSession = await otherAgent.get("/api/auth/get-session").set("Origin", TEST_ORIGIN);
    const otherUserId = otherSession.body.user.id as string;
    const otherConvId = randomUUID();
    await ctx.pool.query(`INSERT INTO conversations (id, user_id, title) VALUES ($1,$2,'other')`, [
      otherConvId,
      otherUserId,
    ]);
    const otherQuote = "other-user keeps this quote";
    const otherContent = "Other tenant message must stay intact.";
    const otherCitation = activeCitation({
      marker: 1,
      documentId: docAId,
      versionId: verAId,
      filename: "doc-a-lock.pdf",
      title: "doc-a-lock",
      location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
      extractionSource: "verbatim",
      verbatimQuote: otherQuote,
    });
    const otherMsgId = randomUUID();
    await ctx.pool.query(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations) VALUES ($1,$2,$3,'assistant',$4, $5::jsonb)`,
      [otherMsgId, otherConvId, otherUserId, otherContent, JSON.stringify([otherCitation])],
    );

    const holder = new pg.Client({ connectionString: ctx.databaseUrl });
    await holder.connect();
    await holder.query("BEGIN");
    await holder.query(`SELECT id FROM messages WHERE id = $1 FOR UPDATE`, [msgId]);

    const deletesInFlight = Promise.all([
      agent.delete(`/api/documents/${docAId}`).set("Origin", TEST_ORIGIN),
      agent.delete(`/api/documents/${docBId}`).set("Origin", TEST_ORIGIN),
    ]);

    const deadline = Date.now() + 20_000;
    let sawContention = false;
    while (Date.now() < deadline) {
      if ((await countOtherSessionsWaitingOnLock(ctx.pool)) >= 2) {
        sawContention = true;
        break;
      }
      await sleep(25);
    }
    if (!sawContention) {
      const dump = await dumpPgStatActivity(ctx.pool);
      await holder.query("ROLLBACK");
      await holder.end();
      throw new Error(
        `Expected at least two sessions waiting on Lock; pg_stat_activity=${JSON.stringify(dump)}`,
      );
    }

    await holder.query("ROLLBACK");
    await holder.end();

    const [resA, resB] = await deletesInFlight;
    expect(resA.status).toBe(204);
    expect(resB.status).toBe(204);

    const ownerRow = await ctx.db.select().from(messages).where(eq(messages.id, msgId));
    expect(ownerRow[0]?.content).toBe(answerText);
    const citations = ownerRow[0]?.citations as unknown[];
    expect(citations).toHaveLength(4);

    for (const raw of [citations[0], citations[2], citations[1]]) {
      const parsed = CitationSnapshotSchema.parse(raw);
      expect(parsed.sourceDeleted).toBe(true);
      expect("verbatimQuote" in parsed).toBe(false);
    }
    expect(CitationSnapshotSchema.parse(citations[0]).filename).toBe("doc-a-lock.pdf");
    expect(CitationSnapshotSchema.parse(citations[1]).filename).toBe("doc-b-lock.pdf");
    expect(CitationSnapshotSchema.parse(citations[0]).location).toEqual({
      kind: "pdf",
      pageStart: 1,
      pageEnd: 1,
    });
    expect(CitationSnapshotSchema.parse(citations[2]).location).toEqual({
      kind: "pdf",
      pageStart: 3,
      pageEnd: 3,
    });

    const citationCParsed = CitationSnapshotSchema.parse(citations[3]);
    expect(citationCParsed.sourceDeleted).toBe(false);
    if (citationCParsed.sourceDeleted === false) {
      expect(citationCParsed.verbatimQuote).toBe("quote-c");
    }

    expect((await ctx.db.select().from(documents).where(eq(documents.id, docAId)))).toHaveLength(0);
    expect((await ctx.db.select().from(documents).where(eq(documents.id, docBId)))).toHaveLength(0);
    expect((await ctx.db.select().from(documents).where(eq(documents.id, docCId)))).toHaveLength(1);

    const jobsA = await ctx.db
      .select()
      .from(blobDeletionJobs)
      .where(eq(blobDeletionJobs.versionId, verAId));
    const jobsB = await ctx.db
      .select()
      .from(blobDeletionJobs)
      .where(eq(blobDeletionJobs.versionId, verBId));
    expect(jobsA.some((j) => j.processedAt === null)).toBe(true);
    expect(jobsB.some((j) => j.processedAt === null)).toBe(true);

    const otherRow = await ctx.db.select().from(messages).where(eq(messages.id, otherMsgId));
    expect(otherRow[0]?.content).toBe(otherContent);
    const otherCitations = otherRow[0]?.citations as Array<Record<string, unknown>>;
    expect(otherCitations?.[0]?.verbatimQuote).toBe(otherQuote);
    expect(otherCitations?.[0]?.sourceDeleted).toBe(false);
  }, 120_000);
});