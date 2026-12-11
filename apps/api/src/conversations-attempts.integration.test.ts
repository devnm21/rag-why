import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversations, messages } from "./db/domain-schema.js";
import { admitTurnAttempt, finalizeAttempt, retryTurnAttempt } from "./repos/conversations.js";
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

async function ownedConversation(): Promise<{
  agent: request.Agent;
  userId: string;
  conversationId: string;
}> {
  const agent = await authedAgent();
  const created = await agent
    .post("/api/conversations")
    .set("Origin", TEST_ORIGIN)
    .send({ title: "Attempts" });
  expect(created.status).toBe(201);
  const session = await agent.get("/api/auth/get-session");
  return {
    agent,
    userId: session.body.user.id as string,
    conversationId: created.body.conversation.id as string,
  };
}

function turnInput(question: string, scopeDocumentIds: string[]) {
  return {
    clientTurnKey: randomUUID(),
    question,
    scopeDocumentIds,
  };
}

describe("conversation attempt recovery", () => {
  it("returns 400 for malformed JSON and 404 for malformed mutation ids", async () => {
    const agent = await authedAgent();
    const badJson = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .set("Content-Type", "application/json")
      .send("{");
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe("VALIDATION_ERROR");

    const badPatch = await agent
      .patch("/api/conversations/not-a-uuid")
      .set("Origin", TEST_ORIGIN)
      .send({ title: "Nope" });
    expect(badPatch.status).toBe(404);
    expect(badPatch.body.error.message).toBe("Conversation not found");

    const badDelete = await agent
      .delete("/api/conversations/not-a-uuid")
      .set("Origin", TEST_ORIGIN);
    expect(badDelete.status).toBe(404);
  });

  it("expires a due attempt on read and reports the committed updatedAt", async () => {
    const { agent, userId, conversationId } = await ownedConversation();
    await admitTurnAttempt(
      userId,
      conversationId,
      turnInput("Expiring", [randomUUID()]),
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      { leaseSeconds: 0 },
    );

    const before = await ctx.db
      .select({ updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    const detail = await agent.get(`/api/conversations/${conversationId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.conversation.turns[0].status).toBe("interrupted");
    expect(detail.body.conversation.turns[0].answer).toBeNull();

    const after = await ctx.db
      .select({ updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(detail.body.conversation.updatedAt).toBe(after[0]?.updatedAt.toISOString());
    expect(detail.body.conversation.updatedAt).not.toBe(before[0]?.updatedAt.toISOString());
  });

  it("expires a due attempt on the next admission without a prior read", async () => {
    const { userId, conversationId } = await ownedConversation();
    const first = turnInput("First", [randomUUID()]);
    await admitTurnAttempt(userId, conversationId, first, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR, { leaseSeconds: 0 });
    const second = await admitTurnAttempt(
      userId,
      conversationId,
      turnInput("Second", [randomUUID()]),
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    expect(second.outcome).toBe("created");
    expect(second.turn.status).toBe("running");

    const rows = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    const firstAssistant = rows.find(
      (row) => row.role === "assistant" && row.clientTurnKey === first.clientTurnKey,
    );
    expect(firstAssistant?.answerStatus).toBe("interrupted");
  });

  it("retries only the latest interrupted turn and rejects a stale finalize", async () => {
    const { userId, conversationId } = await ownedConversation();
    const scopeId = randomUUID();
    const older = turnInput("Older", [randomUUID()]);
    const latest = turnInput("Latest", [scopeId]);
    const admittedOlder = await admitTurnAttempt(userId, conversationId, older, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR, {
      leaseSeconds: 0,
    });
    const admittedLatest = await admitTurnAttempt(userId, conversationId, latest, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR, {
      leaseSeconds: 0,
    });
    expect(admittedLatest.outcome).toBe("created");

    const retryOlder = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: older.clientTurnKey, scopeDocumentIds: [scopeId] },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((error: unknown) => error);
    expect(retryOlder).toMatchObject({ status: 409, code: "ATTEMPT_NOT_RETRYABLE" });

    const retried = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: latest.clientTurnKey, scopeDocumentIds: [randomUUID()] },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    expect(retried.turn.attemptId).not.toBe(admittedLatest.turn.attemptId);
    expect(retried.turn.question).toBe("Latest");
    expect(retried.turn.status).toBe("running");

    const rows = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    expect(rows.filter((row) => row.role === "user")).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(scopeId);
    const latestUser = rows.find(
      (row) => row.role === "user" && row.clientTurnKey === latest.clientTurnKey,
    );
    expect(latestUser?.content).toBe("Latest");
    expect(rows.filter((row) => row.role === "assistant" && row.answerStatus === null)).toHaveLength(
      1,
    );

    const stale = await ctx.db
      .transaction((tx) =>
        finalizeAttempt(userId, conversationId, admittedLatest.turn.attemptId, {
          answerStatus: "abstained",
          content: "stale",
          citations: [],
        }, tx),
      )
      .catch((error: unknown) => error);
    expect(stale).toMatchObject({ status: 409, code: "ATTEMPT_NOT_CURRENT" });

    const afterStale = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    const currentAssistant = afterStale.find((row) => row.attemptId === retried.turn.attemptId);
    expect(currentAssistant?.content).toBe("");
    expect(currentAssistant?.answerStatus).toBeNull();

    await ctx.db.transaction((tx) =>
      finalizeAttempt(userId, conversationId, retried.turn.attemptId, {
        answerStatus: "abstained",
        content: "no evidence",
        citations: [],
      }, tx),
    );
    const saved = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.attemptId, retried.turn.attemptId));
    expect(saved[0]?.answerStatus).toBe("abstained");
    expect(saved[0]?.content).toBe("no evidence");
  });

  it("rejects retry of an older turn while a newer attempt is running", async () => {
    const { userId, conversationId } = await ownedConversation();
    const older = turnInput("Older running neighbor", [randomUUID()]);
    await admitTurnAttempt(userId, conversationId, older, ctx.db, ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR, { leaseSeconds: 0 });
    const newer = await admitTurnAttempt(
      userId,
      conversationId,
      turnInput("Still running", [randomUUID()]),
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    const retryOlder = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey: older.clientTurnKey, scopeDocumentIds: [randomUUID()] },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    ).catch((error: unknown) => error);
    expect(retryOlder).toMatchObject({ status: 409, code: "ATTEMPT_NOT_RETRYABLE" });

    const rows = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    const running = rows.find((row) => row.attemptId === newer.turn.attemptId);
    expect(running?.answerStatus).toBeNull();
    expect(running?.content).toBe("");
  });
});
