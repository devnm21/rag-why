import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { messages } from "../db/domain-schema.js";
import { AppHttpError } from "../http/errors.js";
import {
  finalizeAttempt,
  interruptCurrentAttempt,
} from "../repos/conversation-attempts.js";
import { citationsLineageValid } from "../repos/citation-lineage.js";
import {
  lockScopedDocumentsForShare,
  pinScopedReadyVersions,
} from "../repos/conversation-scope.js";
import { retrieveScopedChunks } from "../repos/retrieval.js";
import {
  abortAttemptSignal,
  clearAttemptAbortSignal,
  registerAttemptAbortSignal,
} from "./attempt-signals.js";
import type { ChatModels } from "./chat-models.js";
import { generationBudgetMs } from "./chat-sse.js";
import type { SseWriter } from "./chat-sse.js";
import type { EvidenceCandidate, ReleasedAnswer } from "./evidence-gate.js";
import { STANDARD_ABSTENTION_MARKDOWN, releaseAnswerDraft, releaseExtractiveAnswer } from "./evidence-gate.js";
import { renderEvidencePrompt } from "./evidence-prompt.js";
import { priorUserQuestionsForCondense, searchQueryFromRewrite } from "./query-condense.js";
import { rankRetrievalCandidates } from "./rank.js";
import type { HybridRetriever, RetrievedCandidate } from "./retriever.js";
import { CHAT_HIT_POOL_LIMIT, selectFinalHits, type PoolHit } from "./select-final-hits.js";
import type { EvidenceHeaderSource } from "./table-evidence.js";

export type RunTurnPipelineInput = {
  userId: string;
  conversationId: string;
  clientTurnKey: string;
  attemptId: string;
  question: string;
  scopeDocumentIds: readonly string[];
  leaseSeconds: number;
  models: ChatModels;
  retriever?: HybridRetriever;
  db: Db;
  sse: SseWriter;
};

type EvidencePool = {
  hits: PoolHit[];
  headerSources: EvidenceHeaderSource[];
};

export async function runTurnPipeline(input: RunTurnPipelineInput): Promise<void> {
  const signal = registerAttemptAbortSignal(input.attemptId);
  const budget = setTimeout(
    () => abortAttemptSignal(input.attemptId),
    generationBudgetMs(input.leaseSeconds),
  );
  input.sse.startHeartbeat(15_000);
  let settled = false;

  const emitTerminal = async (): Promise<void> => {
    const status = await loadAssistantStatus(input);
    if (status === "answered" || status === "abstained" || status === "conflict_flagged") {
      await input.sse.writeDone({
        conversationId: input.conversationId,
        clientTurnKey: input.clientTurnKey,
        attemptId: input.attemptId,
        status,
      });
      return;
    }
    await input.sse.writeInterrupted({
      conversationId: input.conversationId,
      clientTurnKey: input.clientTurnKey,
      attemptId: input.attemptId,
    });
  };

  const failOpen = async (): Promise<void> => {
    if (settled) {
      return;
    }
    settled = true;
    try {
      await input.db.transaction((tx) =>
        interruptCurrentAttempt(input.userId, input.conversationId, input.attemptId, tx),
      );
    } catch {
      // The row read below still decides done versus interrupted.
    }
    await emitTerminal();
  };

  const finishFromRow = async (): Promise<void> => {
    if (settled) {
      return;
    }
    settled = true;
    await emitTerminal();
  };

  try {
    await input.sse.writeAccepted({
      conversationId: input.conversationId,
      clientTurnKey: input.clientTurnKey,
      attemptId: input.attemptId,
    });
    await input.sse.writeProgress({
      stage: "retrieving",
      attemptId: input.attemptId,
      conversationId: input.conversationId,
    });

    let pinnedScope: Array<{ documentId: string; versionId: string }> | null = null;
    if (input.retriever) {
      pinnedScope = await input.db.transaction((tx) =>
        pinScopedReadyVersions(input.userId, input.scopeDocumentIds, tx),
      );
      if (pinnedScope.length !== input.scopeDocumentIds.length) {
        await failOpen();
        return;
      }
    }

    const priorQuestions = await loadPriorUserQuestions(
      input.userId,
      input.conversationId,
      input.clientTurnKey,
      input.db,
    );
    const condensedPrior = priorUserQuestionsForCondense(priorQuestions);
    let queryText = input.question;
    if (signal.aborted) {
      await failOpen();
      return;
    }
    if (condensedPrior.length > 0) {
      try {
        const rewritten = await input.models.condenseQuery({
          currentQuestion: input.question,
          priorUserQuestions: condensedPrior,
          signal,
        });
        queryText = searchQueryFromRewrite(input.question, rewritten);
      } catch {
        queryText = input.question;
      }
    }
    if (signal.aborted) {
      await failOpen();
      return;
    }

    let queryEmbedding: number[];
    try {
      queryEmbedding = await input.models.embedQuery({ text: queryText, signal });
    } catch {
      await failOpen();
      return;
    }
    if (queryEmbedding.length !== 1536 || signal.aborted) {
      await failOpen();
      return;
    }

    const pool = await loadEvidencePool(input, pinnedScope, queryText, queryEmbedding, signal);
    if (signal.aborted) {
      await failOpen();
      return;
    }

    let rerankedIds: string[] | null = null;
    if (pool.hits.length > 0) {
      try {
        rerankedIds = await input.models.listwiseRerank({
          queryText,
          candidates: pool.hits.map((hit) => ({
            chunkId: hit.chunkId,
            label: hit.filename,
            excerpt: hit.sourceExcerpt,
          })),
          signal,
        });
      } catch {
        rerankedIds = null;
      }
    }
    if (signal.aborted) {
      await failOpen();
      return;
    }

    const evidence = selectFinalHits(pool.hits, rerankedIds);
    const released = await draftAnswer(input, evidence, pool.headerSources, signal);
    if (!released) {
      await failOpen();
      return;
    }

    await input.db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`);
      const docsOk = await lockScopedDocumentsForShare(input.userId, [...input.scopeDocumentIds], tx);
      if (!docsOk) {
        await interruptCurrentAttempt(input.userId, input.conversationId, input.attemptId, tx);
        return;
      }
      if (released.citations.length > 0) {
        const lineageOk = await citationsLineageValid(input.userId, released.citations, tx);
        if (!lineageOk) {
          await interruptCurrentAttempt(input.userId, input.conversationId, input.attemptId, tx);
          return;
        }
      }
      try {
        await finalizeAttempt(
          input.userId,
          input.conversationId,
          input.attemptId,
          {
            answerStatus: released.status,
            content: released.markdown,
            citations: released.status === "abstained" ? [] : released.citations,
          },
          tx,
        );
      } catch (error) {
        if (error instanceof AppHttpError && error.code === "ATTEMPT_NOT_CURRENT") {
          return;
        }
        throw error;
      }
    });

    await finishFromRow();
  } catch {
    await failOpen();
  } finally {
    clearTimeout(budget);
    input.sse.stop();
    input.sse.close();
    clearAttemptAbortSignal(input.attemptId);
  }
}

async function draftAnswer(
  input: RunTurnPipelineInput,
  evidence: EvidenceCandidate[],
  headerSources: EvidenceHeaderSource[],
  signal: AbortSignal,
): Promise<Pick<ReleasedAnswer, "status" | "markdown" | "citations"> | null> {
  if (signal.aborted) {
    return null;
  }
  if (evidence.length === 0) {
    await input.sse.writeProgress({
      stage: "checking",
      attemptId: input.attemptId,
      conversationId: input.conversationId,
    });
    return {
      status: "abstained",
      markdown: STANDARD_ABSTENTION_MARKDOWN,
      citations: [],
    };
  }

  await input.sse.writeProgress({
    stage: "answering",
    attemptId: input.attemptId,
    conversationId: input.conversationId,
  });
  const evidenceBlock = renderEvidencePrompt(evidence);
  let draft: string;
  try {
    draft = await input.models.answerWithEvidence({
      question: input.question,
      evidenceBlock,
      signal,
    });
  } catch {
    return null;
  }
  if (signal.aborted) {
    return null;
  }
  await input.sse.writeProgress({
    stage: "checking",
    attemptId: input.attemptId,
    conversationId: input.conversationId,
  });
  const released = releaseAnswerDraft(draft, evidence, { headerSources });
  if (
    released.fallbackReason !== "uncited_claim" &&
    released.fallbackReason !== "unsupported_claim" &&
    released.fallbackReason !== "wrong_number" &&
    released.fallbackReason !== "malformed_status"
  ) {
    return released;
  }
  try {
    const reply = await input.models.answerWithEvidence({
      question: input.question,
      evidenceBlock,
      mode: "extractive",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    return signal.aborted ? null : releaseExtractiveAnswer(reply, evidence);
  } catch {
    return signal.aborted ? null : released;
  }
}

async function loadEvidencePool(
  input: RunTurnPipelineInput,
  pinnedScope: ReadonlyArray<{ documentId: string; versionId: string }> | null,
  queryText: string,
  queryEmbedding: number[],
  signal: AbortSignal,
): Promise<EvidencePool> {
  if (input.retriever) {
    if (!pinnedScope) {
      return { hits: [], headerSources: [] };
    }
    const retrieved = await input.retriever.retrieve({
      userId: input.userId,
      queryText,
      queryEmbedding,
      scope: pinnedScope,
      signal,
    });
    const allowed = new Set(pinnedScope.map((pin) => `${pin.documentId}:${pin.versionId}`));
    const scoped = retrieved.filter((row) => allowed.has(`${row.documentId}:${row.versionId}`));
    return { hits: orderInjectedHits(scoped), headerSources: [] };
  }

  const wide = await retrieveScopedChunks(
    input.userId,
    [...input.scopeDocumentIds],
    { text: queryText, embedding: queryEmbedding },
    input.db,
    { candidateLimit: CHAT_HIT_POOL_LIMIT, includeLegRankings: true },
  );
  const allowedVersions = new Set(
    (wide.legRankings?.scope.documents ?? []).map((doc) => `${doc.documentId}:${doc.versionId}`),
  );
  const hits = wide.hits
    .filter((hit) => allowedVersions.has(`${hit.documentId}:${hit.versionId}`))
    .map((hit) => ({
      chunkId: hit.chunkId,
      documentId: hit.documentId,
      versionId: hit.versionId,
      versionNumber: hit.versionNumber,
      filename: hit.originalFilename,
      title: hit.title,
      location: hit.location,
      extractionSource: hit.extractionSource,
      sourceExcerpt: hit.sourceExcerpt,
      retrievalText: hit.retrievalText,
    }));
  return { hits, headerSources: wide.headerSources };
}

function orderInjectedHits(rows: readonly RetrievedCandidate[]): PoolHit[] {
  const denseIds = rows
    .filter((row) => row.denseRank !== null)
    .sort((a, b) => (a.denseRank ?? 0) - (b.denseRank ?? 0))
    .map((row) => row.chunkId);
  const lexicalIds = rows
    .filter((row) => row.lexicalRank !== null)
    .sort((a, b) => (a.lexicalRank ?? 0) - (b.lexicalRank ?? 0))
    .map((row) => row.chunkId);
  const ordered = rankRetrievalCandidates({
    denseIds,
    lexicalIds,
    limit: CHAT_HIT_POOL_LIMIT,
  });
  const byId = new Map(rows.map((row) => [row.chunkId, row]));
  const hits: PoolHit[] = [];
  for (const ranked of ordered) {
    const row = byId.get(ranked.chunkId);
    if (!row) {
      continue;
    }
    hits.push({
      chunkId: row.chunkId,
      documentId: row.documentId,
      versionId: row.versionId,
      versionNumber: row.versionNumber,
      filename: row.filename,
      title: row.title,
      location: row.location,
      extractionSource: row.extractionSource,
      sourceExcerpt: row.sourceExcerpt,
      retrievalText: row.retrievalText,
    });
  }
  return hits;
}

async function loadAssistantStatus(input: RunTurnPipelineInput): Promise<string | null | undefined> {
  const rows = await input.db
    .select({ answerStatus: messages.answerStatus })
    .from(messages)
    .where(
      and(
        eq(messages.userId, input.userId),
        eq(messages.conversationId, input.conversationId),
        eq(messages.attemptId, input.attemptId),
        eq(messages.role, "assistant"),
      ),
    )
    .limit(1);
  return rows[0]?.answerStatus;
}

async function loadPriorUserQuestions(
  userId: string,
  conversationId: string,
  clientTurnKey: string,
  db: Db,
): Promise<string[]> {
  const rows = await db
    .select({ content: messages.content, clientTurnKey: messages.clientTurnKey })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "user"),
        sql`${messages.clientTurnKey} IS NOT NULL`,
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));
  return rows.filter((row) => row.clientTurnKey !== clientTurnKey).map((row) => row.content);
}
