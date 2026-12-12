import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { STANDARD_ABSTENTION_MARKDOWN } from "./rag/evidence-gate.js";
import {
  authedAgentWithCookie,
  buildAnsweredDraft,
  createScriptedChatModels,
  seedAskableDocument,
} from "./test/chat-runtime-helpers.js";
import { createIntegrationTestContext, TEST_ORIGIN } from "./test/integration-context.js";

const quote = "The committee reviews access,\nretention, and recovery every quarter.";
const copied = "The committee reviews access, retention, and recovery every quarter.";
const formattedDraft = "STATUS: ANSWERED\n\nThe three areas are:\n\n1. **Access** [1]\n2. **Retention** [1]\n3. **Recovery** [1]";

describe("conversation extractive retry", () => {
  it.each([
    { name: "exact source passage", draft: formattedDraft, passages: [{ marker: 1, text: copied }], status: "answered", calls: 2 },
    {
      name: "invented condition",
      draft: formattedDraft,
      passages: [{ marker: 1, text: "The committee reviews access, retention, and recovery every quarter unless waived." }],
      status: "abstained",
      calls: 2,
    },
    { name: "unknown citation", draft: formattedDraft, passages: [{ marker: 2, text: copied }], status: "abstained", calls: 2 },
    { name: "valid first answer", draft: buildAnsweredDraft(copied), passages: [], status: "answered", calls: 1 },
    { name: "model abstention", draft: "STATUS: ABSTAINED", passages: [], status: "abstained", calls: 1 },
  ])("handles $name before committing the turn", async ({ draft, passages, status, calls }) => {
    const requests: Array<{ mode?: string; evidenceBlock: string }> = [];
    const ctx = await createIntegrationTestContext({
      chat: {
        models: {
          ...createScriptedChatModels({}),
          async answerWithEvidence(input) {
            requests.push(input);
            return input.mode === "extractive" ? JSON.stringify({ passages }) : draft;
          },
        },
      },
    });
    try {
      const { agent } = await authedAgentWithCookie(ctx);
      const { documentId, versionId } = await seedAskableDocument(ctx, agent, { filename: "policy.pdf", quote });
      const created = await agent.post("/api/conversations").set("Origin", TEST_ORIGIN).send({});
      const path = `/api/conversations/${created.body.conversation.id}`;
      const sent = await agent.post(`${path}/messages`).set("Origin", TEST_ORIGIN).buffer(true).send({
        clientTurnKey: randomUUID(),
        question: "What three areas does the committee review?",
        scopeDocumentIds: [documentId],
      });
      expect(sent.status).toBe(200);
      expect(sent.text).toContain("event: done");
      const detail = await agent.get(path);
      const [turn] = detail.body.conversation.turns;
      expect(turn.status).toBe(status);
      expect(requests).toHaveLength(calls);
      if (calls === 2) {
        expect(requests[1]).toMatchObject({ mode: "extractive", evidenceBlock: requests[0]?.evidenceBlock });
      }
      expect(turn.answer).toMatchObject(status === "answered" ? {
        content: `${copied} [1]`,
        citations: [{ documentId, versionId, marker: 1, verbatimQuote: quote }],
      } : { content: STANDARD_ABSTENTION_MARKDOWN, citations: [] });
    } finally {
      await ctx.dispose();
    }
  });
});
