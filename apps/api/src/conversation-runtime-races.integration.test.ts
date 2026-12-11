import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { messages } from "./db/domain-schema.js";
import { admitTurnAttempt, finalizeAttempt } from "./repos/conversations.js";
import { authedAgent } from "./test/documents-helpers.js";
import {
  authedAgentWithCookie,
  buildAnsweredDraft,
  createScriptedChatModels,
  pdfLocation,
  seedAskableDocument,
} from "./test/chat-runtime-helpers.js";
import type { RetrievedCandidate } from "./rag/retriever.js";
import {
  createIntegrationTestContext,
  TEST_ORIGIN,
  type IntegrationTestContext,
} from "./test/integration-context.js";

let ctx: IntegrationTestContext;

function parseSse(buffer: string): Array<{ event: string; data: unknown }> {
  return buffer.split("\n\n").flatMap((chunk) => {
    const eventLine = chunk.split("\n").find((line) => line.startsWith("event: "));
    const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
    if (!eventLine || !dataLine || chunk.startsWith(":")) {
      return [];
    }
    return [{ event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) }];
  });
}

function listen(context: IntegrationTestContext): Promise<{ port: number; close: () => void }> {
  const server = context.app.listen(0);
  const port = (server.address() as AddressInfo).port;
  return Promise.resolve({ port, close: () => server.close() });
}

async function postSse(
  port: number,
  cookie: string,
  path: string,
  body: unknown,
): Promise<Array<{ event: string; data: unknown }>> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: TEST_ORIGIN,
          Cookie: cookie,
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolve(parseSse(data)));
      },
    );
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

beforeAll(async () => {
  ctx = await createIntegrationTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.dispose();
}, 120_000);

describe("conversation runtime wire races", () => {
  it("rejects missing auth and an untrusted origin before writing messages", async () => {
    const conversationId = randomUUID();
    const body = {
      clientTurnKey: randomUUID(),
      question: "Hello",
      scopeDocumentIds: [randomUUID()],
    };
    const unauth = await request(ctx.app)
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send(body);
    expect(unauth.status).toBe(401);
    const { agent } = await authedAgentWithCookie(ctx);
    const forbidden = await agent.post(`/api/conversations/${conversationId}/messages`).send(body);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("FORBIDDEN_ORIGIN");
  });

  it("returns Conversation not found for another owner and a question mismatch", async () => {
    const owner = await authedAgent(ctx);
    const created = await owner.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
    const conversationId = created.body.conversation.id as string;
    const other = await authedAgent(ctx);
    const missing = await other
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({
        clientTurnKey: randomUUID(),
        question: "Hello",
        scopeDocumentIds: [randomUUID()],
      });
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe("Conversation not found");

    const session = await owner.get("/api/auth/get-session");
    const userId = session.body.user.id as string;
    const clientTurnKey = randomUUID();
    await admitTurnAttempt(
      userId,
      conversationId,
      { clientTurnKey, question: "same", scopeDocumentIds: [randomUUID()] },
      ctx.db,
      ctx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
    );
    const conflict = await owner
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({ clientTurnKey, question: "different", scopeDocumentIds: [randomUUID()] });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CLIENT_TURN_CONFLICT");
  });

  it("answers from retrieveScopedChunks and omits conflictPair when the table is absent", async () => {
    const quote = "fee cap is nine percent";
    const localCtx = await createIntegrationTestContext({
      chat: { models: createScriptedChatModels({ condenseReply: "fee cap", answerDraft: buildAnsweredDraft(quote) }) },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "policy.pdf", quote });
    const server = await listen(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const events = await postSse(server.port, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey: randomUUID(),
        question: "What is the fee cap?",
        scopeDocumentIds: [seeded.documentId],
      });
      const done = events.find((event) => event.event === "done");
      expect(done?.data).toMatchObject({ status: "answered" });
      const detail = await agent.get(`/api/conversations/${conversationId}`);
      expect(detail.headers["cache-control"]).toBe("no-store");
      const turn = detail.body.conversation.turns[0];
      expect(turn.conflictPair).toBeUndefined();
      expect(turn).not.toHaveProperty("scopeDocumentIds");
      expect(turn.answer.citations[0].verbatimQuote).toBe(quote);
      expect(turn.answer.citations[0].marker).toBe(1);

      const session = await agent.get("/api/auth/get-session");
      const userId = session.body.user.id as string;
      const bareKey = randomUUID();
      const admitted = await admitTurnAttempt(
        userId,
        conversationId,
        { clientTurnKey: bareKey, question: "Bare conflict?", scopeDocumentIds: [seeded.documentId] },
        localCtx.db,
        localCtx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      await localCtx.db.transaction((tx) =>
        finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
          answerStatus: "conflict_flagged",
          content: "The sources disagree [1].",
          citations: [
            {
              sourceDeleted: false,
              marker: 1,
              documentId: seeded.documentId,
              versionId: seeded.versionId,
              versionNumber: 1,
              filename: "policy.pdf",
              title: "policy",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              verbatimQuote: quote,
            },
          ],
        }, tx),
      );
      const bare = await agent.get(`/api/conversations/${conversationId}`);
      const flagged = bare.body.conversation.turns.find(
        (row: { clientTurnKey: string }) => row.clientTurnKey === bareKey,
      );
      expect(flagged.status).toBe("conflict_flagged");
      expect(flagged.conflictPair).toBeUndefined();
    } finally {
      server.close();
      await localCtx.dispose();
    }
  });

  it("keeps RRF order when rerank is not a permutation of the returned hits", async () => {
    const first = "alpha fee is one";
    const second = "beta fee is two";
    let hits: RetrievedCandidate[] = [];
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({
          answerDraft: buildAnsweredDraft(first),
          rerankOrder: ["not-a-hit"],
        }),
        retriever: { retrieve: async () => hits },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "alpha.pdf", quote: first });
    const secondId = randomUUID();
    await localCtx.pool.query(
      `INSERT INTO document_chunks (
        id, chunk_index, version_id, document_id, user_id, text, source_excerpt,
        extraction_source, source_location
      ) VALUES (
        $1, 1, $2, $3,
        (SELECT user_id FROM documents WHERE id = $3),
        $4, $4, 'verbatim', '{"kind":"pdf","pageStart":2,"pageEnd":2}'::jsonb
      )`,
      [secondId, seeded.versionId, seeded.documentId, second],
    );
    hits = [
      {
        chunkId: seeded.chunkId,
        documentId: seeded.documentId,
        versionId: seeded.versionId,
        versionNumber: 1,
        filename: "alpha.pdf",
        title: "alpha",
        location: pdfLocation(1),
        extractionSource: "verbatim",
        sourceExcerpt: first,
        retrievalText: first,
        denseRank: 1,
        lexicalRank: null,
      },
      {
        chunkId: secondId,
        documentId: seeded.documentId,
        versionId: seeded.versionId,
        versionNumber: 1,
        filename: "alpha.pdf",
        title: "alpha",
        location: pdfLocation(2),
        extractionSource: "verbatim",
        sourceExcerpt: second,
        retrievalText: second,
        denseRank: 2,
        lexicalRank: null,
      },
    ];
    const server = await listen(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const events = await postSse(
        server.port,
        cookie,
        `/api/conversations/${created.body.conversation.id}/messages`,
        {
          clientTurnKey: randomUUID(),
          question: "Which fee?",
          scopeDocumentIds: [seeded.documentId],
        },
      );
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ status: "answered" });
      const detail = await agent.get(`/api/conversations/${created.body.conversation.id}`);
      expect(detail.body.conversation.turns[0].answer.citations[0].verbatimQuote).toBe(first);
      expect(detail.body.conversation.turns[0].answer.citations[0].marker).toBe(1);
    } finally {
      server.close();
      await localCtx.dispose();
    }
  });

  it("interrupts a short embedding and abstains when every hit is outside the pin", async () => {
    let retrieveCalls = 0;
    let answerCalls = 0;
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({ embedVector: [1, 2, 3] }),
          answerWithEvidence: async () => {
            answerCalls += 1;
            return buildAnsweredDraft("nope");
          },
        },
        retriever: {
          retrieve: async () => {
            retrieveCalls += 1;
            return [];
          },
        },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "dim.pdf", quote: "dim quote" });
    const server = await listen(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const events = await postSse(server.port, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey: randomUUID(),
        question: "Dim?",
        scopeDocumentIds: [seeded.documentId],
      });
      expect(events.some((event) => event.event === "interrupted")).toBe(true);
      expect(retrieveCalls).toBe(0);
      expect(answerCalls).toBe(0);
    } finally {
      server.close();
      await localCtx.dispose();
    }

    const foreignCtx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({ answerDraft: buildAnsweredDraft("foreign quote") }),
          answerWithEvidence: async () => {
            answerCalls += 1;
            return buildAnsweredDraft("foreign quote");
          },
        },
        retriever: {
          retrieve: async () => [
            {
              chunkId: randomUUID(),
              documentId: randomUUID(),
              versionId: randomUUID(),
              versionNumber: 1,
              filename: "other.pdf",
              title: "Other",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              sourceExcerpt: "foreign quote",
              retrievalText: "foreign quote",
              denseRank: 1,
              lexicalRank: null,
            },
          ],
        },
      },
    });
    answerCalls = 0;
    const foreignAgent = await authedAgentWithCookie(foreignCtx);
    const foreignDoc = await seedAskableDocument(foreignCtx, foreignAgent.agent, {
      filename: "owned.pdf",
      quote: "owned quote",
    });
    const foreignServer = await listen(foreignCtx);
    try {
      const created = await foreignAgent.agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const events = await postSse(
        foreignServer.port,
        foreignAgent.cookie,
        `/api/conversations/${created.body.conversation.id}/messages`,
        {
          clientTurnKey: randomUUID(),
          question: "Owned?",
          scopeDocumentIds: [foreignDoc.documentId],
        },
      );
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ status: "abstained" });
      expect(answerCalls).toBe(0);
      expect(events.some((event) => (event.data as { stage?: string }).stage === "answering")).toBe(false);
    } finally {
      foreignServer.close();
      await foreignCtx.dispose();
    }
  });

  it("abstains on a bad status header and still finalizes the original version after a replacement", async () => {
    const quote = "original fee stays";
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({ answerDraft: `The fee is ${quote} [1].` }),
        retriever: {
          retrieve: async () => [
            {
              chunkId: seeded.chunkId,
              documentId: seeded.documentId,
              versionId: seeded.versionId,
              versionNumber: 1,
              filename: "keep.pdf",
              title: "keep",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              sourceExcerpt: quote,
              retrievalText: quote,
              denseRank: 1,
              lexicalRank: null,
            },
          ],
        },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "keep.pdf", quote });
    const server = await listen(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const bad = await postSse(server.port, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey: randomUUID(),
        question: "Bad status?",
        scopeDocumentIds: [seeded.documentId],
      });
      expect(bad.find((event) => event.event === "done")?.data).toMatchObject({ status: "abstained" });
      const detail = await agent.get(`/api/conversations/${conversationId}`);
      expect(detail.body.conversation.turns[0].answer.citations).toEqual([]);
    } finally {
      server.close();
      await localCtx.dispose();
    }
  });

  it("saves the retrieved version after the active version is replaced", async () => {
    const quote = "original fee stays";
    const replacementId = randomUUID();
    const holder: {
      documentId: string;
      versionId: string;
      chunkId: string;
      pool: IntegrationTestContext["pool"];
    } = {
      documentId: "",
      versionId: "",
      chunkId: "",
      pool: ctx.pool,
    };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({ answerDraft: buildAnsweredDraft(quote) }),
        retriever: {
          retrieve: async () => {
            await holder.pool.query(
              `INSERT INTO document_versions (id, document_id, user_id, version_number, status, ingest_stage, original_filename)
               SELECT $1, id, user_id, 2, 'ready', 'ready', 'v2.pdf' FROM documents WHERE id = $2`,
              [replacementId, holder.documentId],
            );
            await holder.pool.query(`UPDATE documents SET active_version_id = $1 WHERE id = $2`, [
              replacementId,
              holder.documentId,
            ]);
            return [
              {
                chunkId: holder.chunkId,
                documentId: holder.documentId,
                versionId: holder.versionId,
                versionNumber: 1,
                filename: "keep.pdf",
                title: "keep",
                location: pdfLocation(1),
                extractionSource: "verbatim",
                sourceExcerpt: quote,
                retrievalText: quote,
                denseRank: 1,
                lexicalRank: null,
              },
            ];
          },
        },
      },
    });
    holder.pool = localCtx.pool;
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "keep.pdf", quote });
    holder.documentId = seeded.documentId;
    holder.versionId = seeded.versionId;
    holder.chunkId = seeded.chunkId;
    const server = await listen(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const events = await postSse(server.port, cookie, `/api/conversations/${created.body.conversation.id}/messages`, {
        clientTurnKey: randomUUID(),
        question: "Which version?",
        scopeDocumentIds: [seeded.documentId],
      });
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ status: "answered" });
      const detail = await agent.get(`/api/conversations/${created.body.conversation.id}`);
      expect(detail.body.conversation.turns[0].answer.citations[0].versionId).toBe(seeded.versionId);
      expect(detail.body.conversation.turns[0].answer.citations[0].verbatimQuote).toBe(quote);
    } finally {
      server.close();
      await localCtx.dispose();
    }
  });
});
