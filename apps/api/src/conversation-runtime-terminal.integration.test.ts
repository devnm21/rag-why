import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages } from "./db/domain-schema.js";
import { admitTurnAttempt, finalizeAttempt } from "./repos/conversations.js";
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

function parseSse(buffer: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const chunk of buffer.split("\n\n")) {
    if (!chunk.trim() || chunk.startsWith(":")) {
      continue;
    }
    const eventLine = chunk.split("\n").find((line) => line.startsWith("event: "));
    const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
    if (eventLine && dataLine) {
      events.push({
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)),
      });
    }
  }
  return events;
}

async function open(context: IntegrationTestContext): Promise<{ port: number; close: () => void }> {
  const server = context.app.listen(0);
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

function hit(seeded: { chunkId: string; documentId: string; versionId: string }, quote: string): RetrievedCandidate {
  return {
    chunkId: seeded.chunkId,
    documentId: seeded.documentId,
    versionId: seeded.versionId,
    versionNumber: 1,
    filename: "note.pdf",
    title: "note",
    location: pdfLocation(1),
    extractionSource: "verbatim",
    sourceExcerpt: quote,
    retrievalText: quote,
    denseRank: 1,
    lexicalRank: null,
  };
}

describe("conversation runtime terminal races", () => {
  it("returns Document not found before admission when a scope id is missing", async () => {
    const localCtx = await createIntegrationTestContext({
      chat: { models: createScriptedChatModels({}), retriever: { retrieve: async () => [] } },
    });
    const { agent } = await authedAgentWithCookie(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const res = await agent
        .post(`/api/conversations/${created.body.conversation.id}/messages`)
        .set("Origin", TEST_ORIGIN)
        .send({
          clientTurnKey: randomUUID(),
          question: "Missing?",
          scopeDocumentIds: [randomUUID()],
        });
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe("Document not found");
      expect(await localCtx.db.select().from(messages)).toHaveLength(0);
    } finally {
      await localCtx.dispose();
    }
  });

  it("defers a running duplicate and retries only the interrupted turn", async () => {
    const quote = "retry quote";
    let releaseRetrieval: (rows: RetrievedCandidate[]) => void = () => {};
    const gate = new Promise<RetrievedCandidate[]>((resolve) => {
      releaseRetrieval = resolve;
    });
    const holder = { chunkId: "", documentId: "", versionId: "" };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({ answerDraft: buildAnsweredDraft(quote) }),
        retriever: { retrieve: async () => gate },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "retry.pdf", quote });
    holder.chunkId = seeded.chunkId;
    holder.documentId = seeded.documentId;
    holder.versionId = seeded.versionId;
    const server = await open(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const clientTurnKey = randomUUID();
      const first = new Promise<Array<{ event: string; data: unknown }>>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.port,
            path: `/api/conversations/${conversationId}/messages`,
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
        req.write(JSON.stringify({ clientTurnKey, question: quote, scopeDocumentIds: [seeded.documentId] }));
        req.end();
      });
      let attemptId = "";
      for (let i = 0; i < 40 && !attemptId; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const rows = await localCtx.db.select().from(messages).where(eq(messages.clientTurnKey, clientTurnKey));
        attemptId = rows.find((row) => row.role === "assistant")?.attemptId ?? "";
      }
      expect(attemptId).toBeTruthy();
      const duplicate = await agent
        .post(`/api/conversations/${conversationId}/messages`)
        .set("Origin", TEST_ORIGIN)
        .send({ clientTurnKey, question: quote, scopeDocumentIds: [seeded.documentId] });
      expect(duplicate.status).toBe(200);
      expect(duplicate.body).toMatchObject({ outcome: "duplicate", deferred: "detail" });
      expect(duplicate.body.turn.status).toBe("running");
      const other = await agent
        .post(`/api/conversations/${conversationId}/messages`)
        .set("Origin", TEST_ORIGIN)
        .send({ clientTurnKey: randomUUID(), question: "other", scopeDocumentIds: [seeded.documentId] });
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe("ATTEMPT_IN_PROGRESS");
      const cancel = await agent
        .post(`/api/conversations/${conversationId}/attempts/${attemptId}/cancel`)
        .set("Origin", TEST_ORIGIN)
        .send();
      expect(cancel.status).toBe(200);
      expect(cancel.body.turn.status).toBe("interrupted");
      releaseRetrieval([hit(holder, quote)]);
      await first;
      const stale = await agent
        .post(`/api/conversations/${conversationId}/attempts/${attemptId}/cancel`)
        .set("Origin", TEST_ORIGIN)
        .send();
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe("ATTEMPT_NOT_CURRENT");
      const retried = await new Promise<Array<{ event: string; data: unknown }>>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.port,
            path: `/api/conversations/${conversationId}/messages/retry`,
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
        req.write(JSON.stringify({ clientTurnKey, scopeDocumentIds: [seeded.documentId] }));
        req.end();
      });
      expect(retried.find((event) => event.event === "done")?.data).toMatchObject({ status: "answered" });
      const again = await agent
        .post(`/api/conversations/${conversationId}/messages/retry`)
        .set("Origin", TEST_ORIGIN)
        .send({ clientTurnKey, scopeDocumentIds: [seeded.documentId] });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe("ATTEMPT_NOT_RETRYABLE");
    } finally {
      releaseRetrieval([hit(holder, quote)]);
      server.close();
      await localCtx.dispose();
    }
  });

  it("interrupts when the document is deleted before finalize and scrubs a saved quote afterward", async () => {
    const quote = "delete before save";
    let releaseAnswer: (value: string) => void = () => {};
    const answerGate = new Promise<string>((resolve) => {
      releaseAnswer = resolve;
    });
    const holder = { chunkId: "", documentId: "", versionId: "" };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({}),
          answerWithEvidence: async () => answerGate,
        },
        retriever: { retrieve: async () => [hit(holder, quote)] },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "gone.pdf", quote });
    Object.assign(holder, seeded);
    const server = await open(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const running = new Promise<Array<{ event: string; data: unknown }>>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.port,
            path: `/api/conversations/${conversationId}/messages`,
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: cookie },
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
        req.write(
          JSON.stringify({
            clientTurnKey: randomUUID(),
            question: "Delete me?",
            scopeDocumentIds: [seeded.documentId],
          }),
        );
        req.end();
      });
      let seen = false;
      for (let i = 0; i < 40 && !seen; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const rows = await localCtx.db.select().from(messages);
        seen = rows.some((row) => row.role === "assistant");
      }
      expect(seen).toBe(true);
      const deleted = await agent.delete(`/api/documents/${seeded.documentId}`).set("Origin", TEST_ORIGIN);
      expect(deleted.status).toBe(204);
      releaseAnswer(buildAnsweredDraft(quote));
      const events = await running;
      expect(events.some((event) => event.event === "interrupted")).toBe(true);
      const stored = await localCtx.db.select().from(messages);
      expect(JSON.stringify(stored)).not.toContain(quote);
    } finally {
      releaseAnswer(buildAnsweredDraft(quote));
      server.close();
      await localCtx.dispose();
    }
  });

  it("scrubs a saved quote after finalize and keeps the answer text", async () => {
    const quote = "saved then deleted";
    const holder = { chunkId: "", documentId: "", versionId: "" };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: createScriptedChatModels({ answerDraft: buildAnsweredDraft(quote) }),
        retriever: { retrieve: async () => [hit(holder, quote)] },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "later.pdf", quote });
    Object.assign(holder, seeded);
    const server = await open(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const events = await new Promise<Array<{ event: string; data: unknown }>>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.port,
            path: `/api/conversations/${conversationId}/messages`,
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: cookie },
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
        req.write(
          JSON.stringify({
            clientTurnKey: randomUUID(),
            question: "Keep text?",
            scopeDocumentIds: [seeded.documentId],
          }),
        );
        req.end();
      });
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ status: "answered" });
      const deleted = await agent.delete(`/api/documents/${seeded.documentId}`).set("Origin", TEST_ORIGIN);
      expect(deleted.status).toBe(204);
      const detail = await agent.get(`/api/conversations/${conversationId}`);
      const answer = detail.body.conversation.turns[0].answer;
      expect(answer.content).toContain(quote);
      expect(answer.citations[0].sourceDeleted).toBe(true);
      expect(answer.citations[0].verbatimQuote).toBeUndefined();
    } finally {
      server.close();
      await localCtx.dispose();
    }
  });

  it("saves after the client drops the stream and leaves assistant text out of the next prompt", async () => {
    const quote = "client left early";
    const secret = "SECRET_ASSISTANT_PHRASE";
    let releaseAnswer: (value: string) => void = () => {};
    const answerGate = new Promise<string>((resolve) => {
      releaseAnswer = resolve;
    });
    let seenEvidence = "";
    let seenPrior: string[] = [];
    const holder = { chunkId: "", documentId: "", versionId: "" };
    const localCtx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({ answerDraft: buildAnsweredDraft(quote) }),
          condenseQuery: async (input) => {
            seenPrior = [...input.priorUserQuestions];
            return input.currentQuestion;
          },
          answerWithEvidence: async (input) => {
            seenEvidence = input.evidenceBlock;
            return answerGate;
          },
        },
        retriever: { retrieve: async () => [hit(holder, quote)] },
      },
    });
    const { agent, cookie } = await authedAgentWithCookie(localCtx);
    const seeded = await seedAskableDocument(localCtx, agent, { filename: "drop.pdf", quote });
    Object.assign(holder, seeded);
    const server = await open(localCtx);
    try {
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const conversationId = created.body.conversation.id as string;
      const session = await agent.get("/api/auth/get-session");
      const userId = session.body.user.id as string;
      const firstKey = randomUUID();
      const admitted = await admitTurnAttempt(
        userId,
        conversationId,
        { clientTurnKey: firstKey, question: "Earlier user question", scopeDocumentIds: [seeded.documentId] },
        localCtx.db,
        localCtx.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      await localCtx.db.transaction((tx) =>
        finalizeAttempt(userId, conversationId, admitted.turn.attemptId, {
          answerStatus: "answered",
          content: secret,
          citations: [
            {
              sourceDeleted: false,
              marker: 1,
              documentId: seeded.documentId,
              versionId: seeded.versionId,
              versionNumber: 1,
              filename: "drop.pdf",
              title: "drop",
              location: pdfLocation(1),
              extractionSource: "verbatim",
              verbatimQuote: quote,
            },
          ],
        }, tx),
      );
      const clientTurnKey = randomUUID();
      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: server.port,
            path: `/api/conversations/${conversationId}/messages`,
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: cookie },
          },
          (res) => {
            res.on("data", (chunk) => {
              if (String(chunk).includes("event: accepted")) {
                req.destroy();
                resolve();
              }
            });
          },
        );
        req.on("error", () => resolve());
        req.on("close", () => resolve());
        req.write(
          JSON.stringify({ clientTurnKey, question: "Still there?", scopeDocumentIds: [seeded.documentId] }),
        );
        req.end();
      });
      releaseAnswer(buildAnsweredDraft(quote));
      let status: string | null = null;
      for (let i = 0; i < 50 && status !== "answered"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        const rows = await localCtx.db.select().from(messages).where(eq(messages.clientTurnKey, clientTurnKey));
        status = rows.find((row) => row.role === "assistant")?.answerStatus ?? null;
      }
      expect(status).toBe("answered");
      const detail = await agent.get(`/api/conversations/${conversationId}`);
      expect(detail.headers["cache-control"]).toBe("no-store");
      const turn = detail.body.conversation.turns.find(
        (row: { clientTurnKey: string }) => row.clientTurnKey === clientTurnKey,
      );
      expect(turn.status).toBe("answered");
      expect(seenEvidence).not.toContain(secret);
      expect(seenPrior.join("\n")).not.toContain(secret);
      expect(seenPrior).toContain("Earlier user question");
    } finally {
      releaseAnswer(buildAnsweredDraft(quote));
      server.close();
      await localCtx.dispose();
    }
  });
});
