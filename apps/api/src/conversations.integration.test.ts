import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversations, messages } from "./db/domain-schema.js";
import {
  admitTurnAttempt,
  cancelTurnAttempt,
  finalizeAttempt,
  retryTurnAttempt,
} from "./repos/conversations.js";
import { signUp } from "./test/auth-helpers.js";
import {
  createIntegrationTestContext,
  TEST_ORIGIN,
  type IntegrationTestContext,
} from "./test/integration-context.js";

let ctx: IntegrationTestContext;

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

async function authedAgent(): Promise<request.Agent> {
  const agent = request.agent(ctx.app);
  await signUp(agent, `${randomUUID()}@example.com`);
  return agent;
}

function scopeIds(): string[] {
  return [randomUUID()];
}

function activeCitation(marker: number, documentId: string) {
  return {
    sourceDeleted: false as const,
    marker,
    documentId,
    versionId: randomUUID(),
    versionNumber: 1,
    filename: "policy.pdf",
    title: "Policy",
    location: { kind: "pdf" as const, pageStart: 1, pageEnd: 1 },
    extractionSource: "verbatim" as const,
    verbatimQuote: `quote-${marker}`,
  };
}

function deletedCitation(marker: number, documentId: string) {
  return {
    sourceDeleted: true as const,
    marker,
    documentId,
    versionId: randomUUID(),
    versionNumber: 1,
    filename: "gone.pdf",
    title: "Gone",
    location: { kind: "pdf" as const, pageStart: 2, pageEnd: 2 },
    extractionSource: "verbatim" as const,
  };
}

describe("conversations API and attempt repository", () => {
  it("returns 401 on all routes without a session", async () => {
    const id = randomUUID();
    const routes: Array<{ method: "get" | "post" | "patch" | "delete"; path: string }> = [
      { method: "get", path: "/api/conversations" },
      { method: "post", path: "/api/conversations" },
      { method: "get", path: `/api/conversations/${id}` },
      { method: "patch", path: `/api/conversations/${id}` },
      { method: "delete", path: `/api/conversations/${id}` },
    ];
    for (const route of routes) {
      const res = await request(ctx.app)[route.method](route.path);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHORIZED");
    }
  });

  it("returns 403 on authenticated mutations with missing or wrong Origin", async () => {
    const agent = await authedAgent();
    const created = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({});
    const id = created.body.conversation.id as string;

    const missingOrigin = await agent.post("/api/conversations").send({});
    expect(missingOrigin.status).toBe(403);
    expect(missingOrigin.body.error.code).toBe("FORBIDDEN_ORIGIN");

    const wrongOrigin = await agent
      .patch(`/api/conversations/${id}`)
      .set("Origin", "http://evil.example")
      .send({ title: "Renamed" });
    expect(wrongOrigin.status).toBe(403);

    const wrongDelete = await agent
      .delete(`/api/conversations/${id}`)
      .set("Origin", "http://evil.example");
    expect(wrongDelete.status).toBe(403);
  });

  it("masks malformed, missing, and cross-tenant ids as 404", async () => {
    const owner = await authedAgent();
    const other = await authedAgent();
    const created = await owner
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Owned" });
    const id = created.body.conversation.id as string;

    const malformed = await owner.get("/api/conversations/not-a-uuid");
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.message).toBe("Conversation not found");

    const missing = await owner.get(`/api/conversations/${randomUUID()}`);
    expect(missing.status).toBe(404);

    const crossGet = await other.get(`/api/conversations/${id}`);
    expect(crossGet.status).toBe(404);

    const crossPatch = await other
      .patch(`/api/conversations/${id}`)
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Stolen" });
    expect(crossPatch.status).toBe(404);

    const crossDelete = await other
      .delete(`/api/conversations/${id}`)
      .set("Origin", TEST_ORIGIN);
    expect(crossDelete.status).toBe(404);

    const stillThere = await owner.get(`/api/conversations/${id}`);
    expect(stillThere.status).toBe(200);
  });

  it("lists conversations with ordering, cap, and truncated flag", async () => {
    const agent = await authedAgent();
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;

    const ids: string[] = [];
    for (let i = 0; i < 51; i += 1) {
      const id = randomUUID();
      ids.push(id);
      await ctx.db.insert(conversations).values({
        id,
        userId,
        title: `chat-${i.toString().padStart(2, "0")}`,
        updatedAt: sql`now() - make_interval(mins => ${51 - i})`,
      });
    }

    const list = await agent.get("/api/conversations");
    expect(list.status).toBe(200);
    expect(list.body.conversations).toHaveLength(50);
    expect(list.body.truncated).toBe(true);
    expect(list.body.conversations[0].title).toBe("chat-50");
  });

  it("creates default title and validates long titles", async () => {
    const agent = await authedAgent();
    const defaultTitle = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({});
    expect(defaultTitle.status).toBe(201);
    expect(defaultTitle.body.conversation.title).toBe("New chat");

    const blank = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "   " });
    expect(blank.body.conversation.title).toBe("New chat");

    const tooLong = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "x".repeat(121) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("deletes conversations and cascades messages without touching other tenants", async () => {
    const owner = await authedAgent();
    const other = await authedAgent();
    const created = await owner
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Cascade me" });
    const conversationId = created.body.conversation.id as string;
    const session = await owner.get("/api/auth/get-session");
    const userId = session.body.user.id as string;

    await ctx.db.insert(messages).values({
      conversationId,
      userId,
      role: "user",
      content: "hello",
    });

    const otherSession = await other.get("/api/auth/get-session");
    const otherUserId = otherSession.body.user.id as string;
    const otherConvId = randomUUID();
    await ctx.db.insert(conversations).values({
      id: otherConvId,
      userId: otherUserId,
      title: "Other",
    });

    const del = await owner.delete(`/api/conversations/${conversationId}`).set("Origin", TEST_ORIGIN);
    expect(del.status).toBe(204);

    const remaining = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    expect(remaining).toHaveLength(0);

    const otherStill = await ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, otherConvId));
    expect(otherStill).toHaveLength(1);

    const secondDelete = await owner
      .delete(`/api/conversations/${conversationId}`)
      .set("Origin", TEST_ORIGIN);
    expect(secondDelete.status).toBe(404);
  });

  it("runs admit, expiry, retry, finalize, cancel, and detail chronology", async () => {
    const agent = await authedAgent();
    const created = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Turns" });
    const conversationId = created.body.conversation.id as string;
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;

    const keyA = randomUUID();
    const keyB = randomUUID();
    const admitA = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyA, question: "Q1", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      { leaseSeconds: 120 },
    );
    expect(admitA.outcome).toBe("created");
    expect(admitA.turn.status).toBe("running");

    const duplicate = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyA, question: "Q1", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    expect(duplicate.outcome).toBe("duplicate");

    const conflict = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyA, question: "Different", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((e) => e);
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe("CLIENT_TURN_CONFLICT");

    const inProgress = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyB, question: "Q2", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((e) => e);
    expect(inProgress.status).toBe(409);
    expect(inProgress.code).toBe("ATTEMPT_IN_PROGRESS");

    const zeroLease = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyB, question: "Q2", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      { leaseSeconds: 0 },
    ).catch((e) => e);
    expect(zeroLease.status).toBe(409);

    await cancelTurnAttempt(userId, conversationId, admitA.turn.attemptId, ctx.db);

    const detailAfterCancel = await agent.get(`/api/conversations/${conversationId}`);
    expect(detailAfterCancel.body.conversation.turns[0].status).toBe("interrupted");
    expect(detailAfterCancel.body.conversation.turns[0].answer).toBeNull();

    const retried = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyA, scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    expect(retried.turn.status).toBe("running");
    const secondAttemptId = retried.turn.attemptId;

    const staleCancel = await cancelTurnAttempt(
      userId,
      conversationId,
      admitA.turn.attemptId,
      ctx.db,
    ).catch((e) => e);
    expect(staleCancel.code).toBe("ATTEMPT_NOT_CURRENT");

    const docId = randomUUID();
    const outcome = {
      answerStatus: "answered" as const,
      content: "Answer text",
      citations: [activeCitation(1, docId)],
    };
    await ctx.db.transaction(async (tx) => {
      await finalizeAttempt(userId, conversationId, secondAttemptId, outcome, tx);
      const peek = await ctx.db
        .select({ answerStatus: messages.answerStatus, content: messages.content })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            eq(messages.attemptId, secondAttemptId),
            eq(messages.role, "assistant"),
          ),
        )
        .limit(1);
      expect(peek[0]?.answerStatus).toBeNull();
      expect(peek[0]?.content).toBe("");
    });

    const answered = await agent.get(`/api/conversations/${conversationId}`);
    expect(answered.body.conversation.turns[0].status).toBe("answered");
    expect(answered.body.conversation.turns[0].answer.content).toBe("Answer text");

    const staleFinalize = await ctx.db
      .transaction((tx) =>
        finalizeAttempt(userId, conversationId, secondAttemptId, outcome, tx),
      )
      .catch((e) => e);
    expect(staleFinalize.code).toBe("ATTEMPT_NOT_CURRENT");

    const keyC = randomUUID();
    const admitC = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: keyC, question: "Q3", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      { leaseSeconds: 0 },
    );
    expect(admitC.outcome).toBe("created");
    const expiredDetail = await agent.get(`/api/conversations/${conversationId}`);
    const turnC = expiredDetail.body.conversation.turns.find(
      (t: { clientTurnKey: string }) => t.clientTurnKey === keyC,
    );
    expect(turnC.status).toBe("interrupted");

    const admitAfterExpiry = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: randomUUID(), question: "Q4", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    expect(admitAfterExpiry.outcome).toBe("created");

    const chronology = await agent.get(`/api/conversations/${conversationId}`);
    const keys = chronology.body.conversation.turns.map((t: { question: string }) => t.question);
    expect(keys.indexOf("Q1")).toBeLessThan(keys.indexOf("Q3"));
    expect(keys.indexOf("Q3")).toBeLessThan(keys.indexOf("Q4"));
  });

  it("serializes concurrent duplicate admits into one turn", async () => {
    const agent = await authedAgent();
    const created = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Concurrent" });
    const conversationId = created.body.conversation.id as string;
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;
    const key = randomUUID();
    const input = { clientTurnKey: key, question: "Same", scopeDocumentIds: scopeIds() };

    const results = await Promise.all([
      admitTurnAttempt(userId, conversationId, input, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR),
      admitTurnAttempt(userId, conversationId, input, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR),
    ]);
    const outcomes = new Set(results.map((r) => r.outcome));
    expect(outcomes.has("created")).toBe(true);
    expect(outcomes.has("duplicate")).toBe(true);

    const rows = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    const userRows = rows.filter((r) => r.role === "user" && r.clientTurnKey === key);
    const assistantRows = rows.filter((r) => r.role === "assistant" && r.clientTurnKey === key);
    expect(userRows).toHaveLength(1);
    expect(assistantRows).toHaveLength(1);
  });

  it("rejects retry for running or finalized slots", async () => {
    const agent = await authedAgent();
    const created = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Retry rules" });
    const conversationId = created.body.conversation.id as string;
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;
    const key = randomUUID();
    const admitted = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: key, question: "Retry?", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    const runningRetry = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: key, scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((e) => e);
    expect(runningRetry.code).toBe("ATTEMPT_NOT_RETRYABLE");

    const docId = randomUUID();
    await ctx.db.transaction((tx) =>
      finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
        answerStatus: "abstained",
        content: "none",
        citations: [],
      }, tx),
    );

    const finalizedRetry = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: key, scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((e) => e);
    expect(finalizedRetry.code).toBe("ATTEMPT_NOT_RETRYABLE");
  });

  it("round-trips active and source-deleted citations on detail GET", async () => {
    const agent = await authedAgent();
    const created = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Citations" });
    const conversationId = created.body.conversation.id as string;
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;
    const key = randomUUID();
    const admitted = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: key, question: "Cite?", scopeDocumentIds: scopeIds() },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    const docA = randomUUID();
    const docB = randomUUID();
    await ctx.db.transaction((tx) =>
      finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
        answerStatus: "conflict_flagged",
        content: "conflict",
        citations: [activeCitation(1, docA), deletedCitation(2, docB)],
      }, tx),
    );

    const detail = await agent.get(`/api/conversations/${conversationId}`);
    const answer = detail.body.conversation.turns[0].answer;
    expect(answer.citations).toHaveLength(2);
    expect(answer.citations[0].sourceDeleted).toBe(false);
    expect(answer.citations[1].sourceDeleted).toBe(true);
  });
});