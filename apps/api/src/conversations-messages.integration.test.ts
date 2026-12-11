import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CitationSnapshotSchema } from "@rag/shared";
import { documents, messages } from "./db/domain-schema.js";
import { admitTurnAttempt, finalizeAttempt } from "./repos/conversations.js";
import { authedAgent } from "./test/documents-helpers.js";
import {
  authedAgentWithCookie,
  buildAnsweredDraft,
  createDeferredRetriever,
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
  const events: Array<{ event: string; data: unknown }> = [];
  const chunks = buffer.split("\n\n");
  for (const chunk of chunks) {
    if (!chunk.trim() || chunk.startsWith(":")) {
      continue;
    }
    const lines = chunk.split("\n");
    const eventLine = lines.find((line) => line.startsWith("event: "));
    const dataLine = lines.find((line) => line.startsWith("data: "));
    if (eventLine && dataLine) {
      events.push({
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)),
      });
    }
  }
  return events;
}

async function postConversationSse(
  context: IntegrationTestContext,
  cookie: string,
  path: string,
  body: unknown,
): Promise<Array<{ event: string; data: unknown }>> {
  const server = context.app.listen(0);
  const port = (server.address() as AddressInfo).port;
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
        res.on("end", () => {
          server.close();
          resolve(parseSse(data));
        });
      },
    );
    req.on("error", (error) => {
      server.close();
      reject(error);
    });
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

describe("conversation message runtime", () => {
  it("returns 503 when provider and retriever are not injected", async () => {
    const agent = await authedAgent(ctx);
    const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
    const conversationId = created.body.conversation.id as string;
    const res = await agent
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", TEST_ORIGIN)
      .send({
        clientTurnKey: randomUUID(),
        question: "Hello",
        scopeDocumentIds: [randomUUID()],
      });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("PROVIDER_NOT_READY");
  });

  it("streams answered SSE with accepted before deferred retriever resolves", async () => {
    const quote = "fee cap is nine percent";
    let releaseRetrieval: () => void = () => {};
    const retrievalGate = new Promise<RetrievedCandidate[]>((resolve) => {
      releaseRetrieval = () =>
        resolve([
          {
            chunkId: randomUUID(),
            documentId: "pending",
            versionId: "pending",
            versionNumber: 1,
            filename: "policy.pdf",
            title: "Policy",
            location: pdfLocation(1),
            extractionSource: "verbatim",
            sourceExcerpt: quote,
            retrievalText: quote,
            denseRank: 1,
            lexicalRank: null,
          },
        ]);
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const seeded = {
      documentId: "",
      versionId: "",
      chunkId: "",
    };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({
          answerDraft: buildAnsweredDraft(quote),
        }),
        retriever: createDeferredRetriever(async () => {
          const rows = await retrievalGate;
          return rows.map((row) => ({
            ...row,
            documentId: seeded.documentId,
            versionId: seeded.versionId,
            chunkId: seeded.chunkId,
          }));
        }),
      },
    });
    const { agent: localAgent, cookie } = await authedAgentWithCookie(localCtx);
    const seededDoc = await seedAskableDocument(localCtx, localAgent, {
      filename: "policy.pdf",
      quote,
    });
    seeded.documentId = seededDoc.documentId;
    seeded.versionId = seededDoc.versionId;
    seeded.chunkId = seededDoc.chunkId;

    try {
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      const clientTurnKey = randomUUID();
      const ssePromise = postConversationSse(localCtx, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey,
        question: "What is the fee cap?",
        scopeDocumentIds: [seededDoc.documentId],
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      releaseRetrieval();
      const events = await ssePromise;
      expect(events[0]?.event).toBe("accepted");
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ status: "answered" });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      await localCtx.dispose();
    }
  });

  it("returns finished duplicate JSON without calling the retriever", async () => {
    const retriever = { retrieve: vi.fn(async () => []) };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({}),
        retriever,
      },
    });
    const { agent: localAgent } = await authedAgentWithCookie(localCtx);
    const quote = "fee cap is nine percent";
    const seeded = await seedAskableDocument(localCtx, localAgent, { filename: "rates.pdf", quote });
    try {
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      const session = await localAgent.get("/api/auth/get-session");
      const userId = session.body.user.id as string;
      const clientTurnKey = randomUUID();
      const admitted = await admitTurnAttempt(
        userId,
        conversationId,
        { clientTurnKey, question: "rate?", scopeDocumentIds: [seeded.documentId] },
        localCtx.db,
        localCtx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      await localCtx.db.transaction((tx) =>
        finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
          answerStatus: "answered",
          content: `${quote} [1].`,
          citations: [
            CitationSnapshotSchema.parse({
              sourceDeleted: false,
              marker: 1,
              documentId: seeded.documentId,
              versionId: seeded.versionId,
              versionNumber: 1,
              filename: "rates.pdf",
              title: "rates.pdf",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              verbatimQuote: quote,
            }),
          ],
        }, tx),
      );
      const duplicate = await localAgent
        .post(`/api/conversations/${conversationId}/messages`)
        .set("Origin", TEST_ORIGIN)
        .send({
          clientTurnKey,
          question: "rate?",
          scopeDocumentIds: [seeded.documentId],
        });
      expect(duplicate.status).toBe(200);
      expect(duplicate.body.outcome).toBe("duplicate");
      expect(duplicate.body.turn.status).toBe("answered");
      expect(retriever.retrieve).not.toHaveBeenCalled();
    } finally {
      await localCtx.dispose();
    }
  });

  it("returns 409 when scoped documents are not ready", async () => {
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({}),
        retriever: { retrieve: async () => [] },
      },
    });
    const { agent: localAgent } = await authedAgentWithCookie(localCtx);
    const upload = await seedAskableDocument(localCtx, localAgent, {
      filename: "queued.pdf",
      quote: "queued quote",
    });
    await localCtx.db
      .update(documents)
      .set({ activeVersionId: null })
      .where(eq(documents.id, upload.documentId));

    try {
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      const res = await localAgent
        .post(`/api/conversations/${conversationId}/messages`)
        .set("Origin", TEST_ORIGIN)
        .send({
          clientTurnKey: randomUUID(),
          question: "Q",
          scopeDocumentIds: [upload.documentId],
        });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("SCOPE_NOT_READY");
      expect(res.body.error.message).toBe("Document is not ready");
      const rows = await localCtx.db.select().from(messages);
      expect(rows.length).toBe(0);
    } finally {
      await localCtx.dispose();
    }
  });

  it("parses conflict detail on GET after conflict_flagged answer", async () => {
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({}),
        retriever: { retrieve: async () => [] },
      },
    });
    const { agent: localAgent } = await authedAgentWithCookie(localCtx);
    const quoteA = "Cap is 10% for refunds.";
    const quoteB = "Cap is 20% for refunds.";
    const docA = await seedAskableDocument(localCtx, localAgent, { filename: "a.pdf", quote: quoteA });
    const docB = await seedAskableDocument(localCtx, localAgent, { filename: "b.pdf", quote: quoteB });
    const conflictMarkdown = [
      "| Issue | Value |",
      "| --- | --- |",
      "| Cap | 10% [1] |",
      "| Cap | 20% [2] |",
    ].join("\n");

    try {
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      const session = await localAgent.get("/api/auth/get-session");
      const userId = session.body.user.id as string;
      const clientTurnKey = randomUUID();
      const admitted = await admitTurnAttempt(
        userId,
        conversationId,
        { clientTurnKey, question: "Conflict?", scopeDocumentIds: [docA.documentId, docB.documentId] },
        localCtx.db,
        localCtx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      await localCtx.db.transaction((tx) =>
        finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
          answerStatus: "conflict_flagged",
          content: conflictMarkdown,
          citations: [
            CitationSnapshotSchema.parse({
              sourceDeleted: false,
              marker: 1,
              documentId: docA.documentId,
              versionId: docA.versionId,
              versionNumber: 1,
              filename: "a.pdf",
              title: "a.pdf",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              verbatimQuote: quoteA,
            }),
            CitationSnapshotSchema.parse({
              sourceDeleted: false,
              marker: 2,
              documentId: docB.documentId,
              versionId: docB.versionId,
              versionNumber: 1,
              filename: "b.pdf",
              title: "b.pdf",
              location: pdfLocation(2),
              extractionSource: "verbatim",
              verbatimQuote: quoteB,
            }),
          ],
        }, tx),
      );
      const detail = await localAgent.get(`/api/conversations/${conversationId}`);
      expect(detail.body.conversation.turns[0].status).toBe("conflict_flagged");
      expect(detail.body.conversation.turns[0].conflictPair).toEqual({
        issue: "Cap",
        left: { marker: 1, value: "10%" },
        right: { marker: 2, value: "20%" },
      });
    } finally {
      await localCtx.dispose();
    }
  });

  it("uses original question when condenser drops an identifier", async () => {
    const uuid = randomUUID();
    let embeddedText = "";
    try {
      const localCtxModels = createScriptedChatModels(
        {
          condenseReply: "generic question without id",
          answerDraft: buildAnsweredDraft("value nine"),
        },
        (text) => {
          embeddedText = text;
        },
      );
      const withSpy = await createIntegrationTestContext({
        chat: { models: localCtxModels, retriever: { retrieve: async () => [] } },
      });
      const { agent: localAgent, cookie } = await authedAgentWithCookie(withSpy);
      const seeded = await seedAskableDocument(withSpy, localAgent, {
        filename: "id.pdf",
        quote: "value nine",
      });
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      await postConversationSse(withSpy, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey: randomUUID(),
        question: `What is policy ${uuid}?`,
        scopeDocumentIds: [seeded.documentId],
      });
      expect(embeddedText).toContain(uuid);
      await withSpy.dispose();
    } finally {
      // no-op
    }
  });

  it("cancels the running attempt with 200 JSON", async () => {
    const quote = "cancel me";
    let resolveAnswer: () => void = () => {};
    const answerGate = new Promise<string>((resolve) => {
      resolveAnswer = () => resolve(buildAnsweredDraft(quote));
    });
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({}),
          answerWithEvidence: async () => answerGate,
        },
        retriever: {
          async retrieve() {
            return [
              {
                chunkId: seeded.chunkId,
                documentId: seeded.documentId,
                versionId: seeded.versionId,
                versionNumber: 1,
                filename: "cancel.pdf",
                title: "Cancel",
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
    const { agent: localAgent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, localAgent, { filename: "cancel.pdf", quote });
    try {
      const created = await localAgent
        .post("/api/conversations")
        .set("Origin", TEST_ORIGIN)
        .send({});
      const conversationId = created.body.conversation.id as string;
      const clientTurnKey = randomUUID();
      const ssePromise = postConversationSse(localCtx, cookie, `/api/conversations/${conversationId}/messages`, {
        clientTurnKey,
        question: "cancel?",
        scopeDocumentIds: [seeded.documentId],
      });
      let attempt: string | undefined;
      for (let attemptWait = 0; attemptWait < 25; attemptWait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        const running = await localCtx.db
          .select()
          .from(messages)
          .where(eq(messages.clientTurnKey, clientTurnKey))
          .limit(2);
        const found = running.find((row) => row.role === "assistant")?.attemptId;
        attempt = found ?? undefined;
        if (attempt) {
          break;
        }
      }
      expect(attempt).toBeTruthy();
      const cancel = await localAgent
        .post(`/api/conversations/${conversationId}/attempts/${attempt!}/cancel`)
        .set("Origin", TEST_ORIGIN)
        .send();
      expect(cancel.status).toBe(200);
      expect(cancel.body.turn.status).toBe("interrupted");
      resolveAnswer();
      await ssePromise;
    } finally {
      await localCtx.dispose();
    }
  });
});