import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db/index.js";
import { messages, userChatHourQuota } from "./db/domain-schema.js";
import {
  admitTurnAttempt,
  interruptCurrentAttempt,
  retryTurnAttempt,
} from "./repos/conversations.js";
import {
  authedAgentWithCookie,
  createDeferredRetriever,
  createScriptedChatModels,
  seedAskableDocument,
} from "./test/chat-runtime-helpers.js";
import { TEST_ORIGIN, createIntegrationTestContext, type IntegrationTestContext } from "./test/integration-context.js";

const CHAT_QUOTA_LIMIT = 2;

async function loadChatHourQuotaForUser(userId: string, db: Db) {
  const [quota] = await db
    .select({ windowStart: userChatHourQuota.windowStart, turnCount: userChatHourQuota.turnCount })
    .from(userChatHourQuota)
    .where(eq(userChatHourQuota.userId, userId));
  return quota ?? null;
}

async function seedQuotaAtHourOffset(userId: string, offset: number, db: Db) {
  await db.insert(userChatHourQuota).values({
    userId,
    windowStart: sql`date_trunc('hour', statement_timestamp(), 'UTC') + (${offset} * interval '1 hour')`,
    turnCount: CHAT_QUOTA_LIMIT,
  });
}

describe("per-user fixed UTC hour chat quota", () => {
  let ctx: IntegrationTestContext;
  let releaseRetrieval!: () => void;
  let retrievalGate: Promise<void>;

  beforeEach(async () => {
    let unlock!: () => void;
    retrievalGate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    releaseRetrieval = unlock!;
    ctx = await createIntegrationTestContext({
      envOverrides: { MAX_CHAT_TURNS_PER_HOUR: CHAT_QUOTA_LIMIT },
      chat: {
        models: createScriptedChatModels({}),
        retriever: createDeferredRetriever(async () => {
          await retrievalGate;
          return [];
        }),
      },
    });
  }, 120_000);

  afterEach(async () => {
    releaseRetrieval();
    await ctx.dispose();
  }, 120_000);

  async function postMessageQuick(
    cookie: string,
    conversationId: string,
    clientTurnKey: string,
    scopeDocumentIds: string[],
  ): Promise<{ status: number; body: unknown; retryAfter?: string }> {
    const server = ctx.app.listen(0);
    const port = (server.address() as AddressInfo).port;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: `/api/conversations/${conversationId}/messages`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            Cookie: cookie,
          },
        },
        (res) => {
          const retryAfter = res.headers["retry-after"];
          if (res.statusCode === 429) {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              server.close();
              resolve({
                status: 429,
                body: JSON.parse(data),
                ...(typeof retryAfter === "string" ? { retryAfter } : {}),
              });
            });
            return;
          }
          res.destroy();
          server.close();
          resolve({
            status: res.statusCode ?? 0,
            body: null,
            ...(typeof retryAfter === "string" ? { retryAfter } : {}),
          });
        },
      );
      req.on("error", (error) => {
        server.close();
        reject(error);
      });
      req.write(
        JSON.stringify({
          clientTurnKey,
          question: "What is the fee cap?",
          scopeDocumentIds,
        }),
      );
      req.end();
    });
  }

  async function ownedConversations(count: number): Promise<{
    agent: Awaited<ReturnType<typeof authedAgentWithCookie>>["agent"];
    cookie: string;
    userId: string;
    conversationIds: string[];
    scopeId: string;
  }> {
    const { agent, cookie } = await authedAgentWithCookie(ctx);
    const seeded = await seedAskableDocument(ctx, agent, {
      filename: "policy.pdf",
      quote: "fee cap is nine percent",
    });
    const session = await agent.get("/api/auth/get-session");
    const userId = session.body.user.id as string;
    const conversationIds: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      conversationIds.push(created.body.conversation.id as string);
    }
    return { agent, cookie, userId, conversationIds, scopeId: seeded.documentId };
  }

  it("serializes concurrent admissions across conversations at the quota boundary", async () => {
    const { cookie, userId, conversationIds, scopeId } = await ownedConversations(4);
    const attempts = await Promise.all(
      conversationIds.map((conversationId) =>
        postMessageQuick(cookie, conversationId, randomUUID(), [scopeId]),
      ),
    );
    const admitted = attempts.filter((result) => result.status === 200);
    const rejected = attempts.filter((result) => result.status === 429);
    expect(admitted).toHaveLength(CHAT_QUOTA_LIMIT);
    expect(rejected).toHaveLength(2);
    for (const result of rejected) {
      expect(result.body).toMatchObject({
        error: { code: "CHAT_QUOTA_EXCEEDED" },
      });
      expect(result.retryAfter).toBeDefined();
      expect(Number(result.retryAfter)).toBeGreaterThanOrEqual(1);
    }
    const quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota?.turnCount).toBe(CHAT_QUOTA_LIMIT);
    const running = await ctx.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.role, "assistant"), isNull(messages.answerStatus)));
    expect(running.length).toBeLessThanOrEqual(CHAT_QUOTA_LIMIT);
  });

  it("isolates quota per user", async () => {
    const owner = await ownedConversations(CHAT_QUOTA_LIMIT);
    for (const conversationId of owner.conversationIds) {
      const res = await postMessageQuick(
        owner.cookie,
        conversationId,
        randomUUID(),
        [owner.scopeId],
      );
      expect(res.status).toBe(200);
    }
    const spilloverConversation = await owner.agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({});
    const blocked = await postMessageQuick(
      owner.cookie,
      spilloverConversation.body.conversation.id as string,
      randomUUID(),
      [owner.scopeId],
    );
    expect(blocked.status).toBe(429);

    const { agent: otherAgent, cookie: otherCookie } = await authedAgentWithCookie(ctx);
    const otherCreated = await otherAgent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
    const otherConversationId = otherCreated.body.conversation.id as string;
    const otherSeed = await seedAskableDocument(ctx, otherAgent, {
      filename: "other.pdf",
      quote: "other quote text",
    });
    const otherRes = await postMessageQuick(
      otherCookie,
      otherConversationId,
      randomUUID(),
      [otherSeed.documentId],
    );
    expect(otherRes.status).not.toBe(429);
  });

  it("consumes on retry that starts and rejects quota without changing interrupted attempt", async () => {
    const { userId, conversationIds, scopeId } = await ownedConversations(1);
    const conversationId = conversationIds[0]!;
    const clientTurnKey = randomUUID();
    const admitted = await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey, question: "Retry me", scopeDocumentIds: [scopeId] },
      ctx.db,
      CHAT_QUOTA_LIMIT,
      { leaseSeconds: 120 },
    );
    await ctx.db.transaction((tx) =>
      interruptCurrentAttempt(userId, conversationId, admitted.turn.attemptId, tx),
    );

    const retried = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey, scopeDocumentIds: [scopeId] },
      ctx.db,
      CHAT_QUOTA_LIMIT,
    );
    expect(retried.turn.status).toBe("running");
    let quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota?.turnCount).toBe(2);

    await ctx.db.transaction((tx) =>
      interruptCurrentAttempt(userId, conversationId, retried.turn.attemptId, tx),
    );

    const quotaBlocked = await retryTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey, scopeDocumentIds: [scopeId] },
      ctx.db,
      CHAT_QUOTA_LIMIT,
    ).catch((error: unknown) => error);
    expect(quotaBlocked).toMatchObject({ status: 429, code: "CHAT_QUOTA_EXCEEDED" });
    quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota?.turnCount).toBe(2);
    const assistantRows = await ctx.db
      .select({ answerStatus: messages.answerStatus })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.role, "assistant")));
    expect(assistantRows[0]?.answerStatus).toBe("interrupted");
  });

  it("returns duplicate JSON at the cap without incrementing the counter", async () => {
    const { agent, cookie, userId, conversationIds, scopeId } = await ownedConversations(2);
    const clientTurnKey = randomUUID();
    const first = await postMessageQuick(cookie, conversationIds[0]!, clientTurnKey, [scopeId]);
    const second = await postMessageQuick(cookie, conversationIds[1]!, randomUUID(), [scopeId]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const before = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(before?.turnCount).toBe(CHAT_QUOTA_LIMIT);

    const duplicate = await agent
      .post(`/api/conversations/${conversationIds[0]}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({
        clientTurnKey,
        question: "What is the fee cap?",
        scopeDocumentIds: [scopeId],
      });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.outcome).toBe("duplicate");
    const after = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(after?.turnCount).toBe(CHAT_QUOTA_LIMIT);
  });

  it("resets on the next UTC hour and does not refund on conversation delete", async () => {
    const { agent, cookie, userId, conversationIds, scopeId } = await ownedConversations(1);
    await seedQuotaAtHourOffset(userId, -1, ctx.db);
    const admitted = await postMessageQuick(
      cookie,
      conversationIds[0]!,
      randomUUID(),
      [scopeId],
    );
    expect(admitted.status).not.toBe(429);
    const quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota?.turnCount).toBe(1);
    const hourCheck = await ctx.pool.query<{ matches: boolean }>(
      `SELECT window_start = (date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS matches
       FROM user_chat_hour_quota WHERE user_id = $1`,
      [userId],
    );
    expect(hourCheck.rows[0]?.matches).toBe(true);

    const extraConversation = await agent
      .post("/api/conversations")
      .set("Origin", TEST_ORIGIN)
      .send({});
    await postMessageQuick(
      cookie,
      extraConversation.body.conversation.id as string,
      randomUUID(),
      [scopeId],
    );
    const atCap = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(atCap?.turnCount).toBe(CHAT_QUOTA_LIMIT);
    await agent.delete(`/api/conversations/${conversationIds[0]}`).set("Origin", TEST_ORIGIN);
    const afterDelete = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(afterDelete?.turnCount).toBe(CHAT_QUOTA_LIMIT);
  });

  it("does not rewind a quota window another admission has already advanced", async () => {
    const { cookie, userId, conversationIds, scopeId } = await ownedConversations(1);
    await seedQuotaAtHourOffset(userId, 1, ctx.db);
    const newerWindow = await loadChatHourQuotaForUser(userId, ctx.db);
    const blocked = await postMessageQuick(cookie, conversationIds[0]!, randomUUID(), [scopeId]);

    expect(blocked.status).toBe(429);
    expect(await loadChatHourQuotaForUser(userId, ctx.db)).toEqual(newerWindow);
  });

  it("does not spend quota on rejected scope or busy in-progress admission", async () => {
    const { agent, userId, conversationIds, scopeId } = await ownedConversations(1);
    const conversationId = conversationIds[0]!;
    const missingScope = await agent
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({
        clientTurnKey: randomUUID(),
        question: "Q",
        scopeDocumentIds: [randomUUID()],
      });
    expect(missingScope.status).toBe(404);
    let quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota).toBeNull();

    const clientTurnKey = randomUUID();
    await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey, question: "Busy", scopeDocumentIds: [scopeId] },
      ctx.db,
      CHAT_QUOTA_LIMIT,
      { leaseSeconds: 120 },
    );
    const busy = await agent
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({
        clientTurnKey: randomUUID(),
        question: "Other",
        scopeDocumentIds: [scopeId],
      });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe("ATTEMPT_IN_PROGRESS");
    quota = await loadChatHourQuotaForUser(userId, ctx.db);
    expect(quota?.turnCount).toBe(1);
  });
});
