import { randomUUID } from "node:crypto";
import type { ChatModels } from "../rag/chat-models.js";
import type { SourceLocation } from "@rag/shared";
import type { HybridRetriever, RetrievedCandidate } from "../rag/retriever.js";

export async function authedAgentWithCookie(
  ctx: IntegrationTestContext,
): Promise<{ agent: request.Agent; cookie: string }> {
  const agent = request.agent(ctx.app);
  const res = await signUpReturning(agent, `${randomUUID()}@example.com`);
  const cookie = sessionCookieHeader(res.headers["set-cookie"]);
  if (!cookie) {
    throw new Error("Missing session cookie after sign-up");
  }
  return { agent, cookie };
}

export function pdfLocation(page: number): SourceLocation {
  return { kind: "pdf", pageStart: page, pageEnd: page };
}
import request from "supertest";
import type { IntegrationTestContext } from "./integration-context.js";
import { TEST_ORIGIN } from "./integration-context.js";
import { markVersionReady, uploadNew } from "./documents-helpers.js";
import { sessionCookieHeader, signUpReturning } from "./auth-helpers.js";
import { minimalPdfBuffer } from "./pdf-fixtures.js";
import { embeddingVectorLiteral } from "../ingest/embeddings.js";

export type ScriptedChatBehavior = {
  condenseReply?: string;
  embedVector?: number[];
  rerankOrder?: string[];
  answerDraft?: string;
  condenseThrows?: boolean;
  embedThrows?: boolean;
  rerankThrows?: boolean;
  answerThrows?: boolean;
};

export function createScriptedChatModels(
  behavior: ScriptedChatBehavior,
  onEmbed?: (text: string) => void,
): ChatModels {
  const vector =
    behavior.embedVector ??
    Array.from({ length: 1536 }, (_, index) => (index === 0 ? 1 : 0));
  return {
    async condenseQuery() {
      if (behavior.condenseThrows) {
        throw new Error("condense failed");
      }
      return behavior.condenseReply ?? "condensed";
    },
    async embedQuery(input) {
      onEmbed?.(input.text);
      if (behavior.embedThrows) {
        throw new Error("embed failed");
      }
      if (vector.length !== 1536) {
        return vector;
      }
      return vector;
    },
    async listwiseRerank(input) {
      if (behavior.rerankThrows) {
        throw new Error("rerank failed");
      }
      if (behavior.rerankOrder) {
        return behavior.rerankOrder;
      }
      return input.candidates.map((row) => row.chunkId);
    },
    async answerWithEvidence() {
      if (behavior.answerThrows) {
        throw new Error("answer failed");
      }
      return (
        behavior.answerDraft ??
        "STATUS: ABSTAINED\n\nThe selected documents do not contain a supported answer to this question."
      );
    },
  };
}

export function createDeferredRetriever(
  resolver: () => Promise<RetrievedCandidate[]>,
): HybridRetriever & { calls: number } {
  const state = { calls: 0 };
  const retriever: HybridRetriever & { calls: number } = {
    calls: 0,
    async retrieve() {
      state.calls += 1;
      return resolver();
    },
  };
  Object.defineProperty(retriever, "calls", {
    get() {
      return state.calls;
    },
  });
  return retriever;
}

export async function seedAskableDocument(
  ctx: IntegrationTestContext,
  agent: import("supertest").Agent,
  options: {
    filename: string;
    quote: string;
    title?: string;
  },
): Promise<{ documentId: string; versionId: string; chunkId: string }> {
  const upload = await uploadNew(agent, options.filename, minimalPdfBuffer(options.quote));
  const documentId = upload.body.document.id as string;
  const versionId = upload.body.document.latestVersion.id as string;
  await markVersionReady(ctx, documentId, versionId, true, {
    summary: "summary",
    docType: "Policy",
    starterQuestions: ["Q?"],
  });
  const chunkId = randomUUID();
  await ctx.pool.query(
    `INSERT INTO document_chunks (
      id, chunk_index, version_id, document_id, user_id, text, source_excerpt,
      extraction_source, source_location, embedding
    ) VALUES (
      $1, 0, $2, $3,
      (SELECT user_id FROM documents WHERE id = $3),
      $4, $4, 'verbatim', '{"kind":"pdf","pageStart":1,"pageEnd":1}'::jsonb,
      $5::vector
    )`,
    [
      chunkId,
      versionId,
      documentId,
      options.quote,
      embeddingVectorLiteral(Array.from({ length: 1536 }, (_, index) => (index === 0 ? 1 : 0))),
    ],
  );
  return { documentId, versionId, chunkId };
}

export function buildAnsweredDraft(quote: string, marker = 1): string {
  return `STATUS: ANSWERED\n\n${quote} [${marker}]`;
}

export function buildConflictDraft(
  issue: string,
  leftValue: string,
  rightValue: string,
): string {
  return [
    "STATUS: CONFLICT",
    "",
    "| Issue | Value |",
    "| --- | --- |",
    `| ${issue} | ${leftValue} [1] |`,
    `| ${issue} | ${rightValue} [2] |`,
  ].join("\n");
}