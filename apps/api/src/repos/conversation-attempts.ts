/**
 * Fenced admit, retry, cancel, and finalize for one assistant slot.
 *
 * Not mounted over HTTP. The next slice wraps these inside retrieval and commits
 * finalize only after it holds scoped document rows FOR SHARE in id order.
 * scopeDocumentIds is validated and discarded. Retry replaces only the latest
 * interrupted turn, keeping the stored question and writing a new attempt id.
 * Running is assistant answer_status IS NULL. interrupted is server-owned.
 * Conditional updates match attempt_id so a stale run cannot overwrite a retry or a finished answer.
 */
import { randomUUID } from "node:crypto";
import {
  AdmitTurnInputSchema,
  FinalizeAttemptOutcomeSchema,
  RetryTurnInputSchema,
  type AdmitTurnInput,
  type ConversationTurn,
  type FinalizeAttemptOutcome,
  type RetryTurnInput,
} from "@rag/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { conversations, messages } from "../db/domain-schema.js";
import { uniqueViolationConstraint, rethrowIfUniqueViolation } from "../http/db-errors.js";
import { AppHttpError } from "../http/errors.js";
import { mapTurnFromRows } from "./conversation-presenter.js";
import {
  isDefaultConversationTitle,
  shortConversationTitleFromQuestion,
} from "./conversation-title.js";
import {
  expireRunningAttemptsInConversation,
  lockConversationForUpdate,
  lockConversationMessages,
  notFoundConversation,
  resolveLeaseSeconds,
} from "./conversation-lock.js";
import { consumeChatTurnHourQuota } from "./user-chat-hour-quota.js";

const RUNNING_ATTEMPT_CONSTRAINT = "messages_one_running_attempt_per_conversation_unique";

type MessageRecord = typeof messages.$inferSelect;

export type AdmitTurnResult = {
  outcome: "created" | "duplicate";
  turn: ConversationTurn;
};

export type RetryTurnResult = {
  turn: ConversationTurn;
};

function parseAdmitInput(raw: AdmitTurnInput): AdmitTurnInput {
  const parsed = AdmitTurnInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", parsed.error.flatten());
  }
  return parsed.data;
}

function parseRetryInput(raw: RetryTurnInput): RetryTurnInput {
  const parsed = RetryTurnInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", parsed.error.flatten());
  }
  return parsed.data;
}

async function hasRunningAssistantSlot(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<boolean> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "assistant"),
        isNull(messages.answerStatus),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function findTurnRowsByClientKey(
  userId: string,
  conversationId: string,
  clientTurnKey: string,
  tx: DbOrTx,
): Promise<{ user: MessageRecord; assistant: MessageRecord } | null> {
  const userRows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "user"),
        eq(messages.clientTurnKey, clientTurnKey),
      ),
    )
    .limit(1);
  const userRow = userRows[0];
  if (!userRow) {
    return null;
  }
  const assistantRows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "assistant"),
        eq(messages.clientTurnKey, clientTurnKey),
      ),
    )
    .limit(1);
  const assistant = assistantRows[0];
  if (!assistant) {
    throw new AppHttpError(500, "INTERNAL_ERROR", "Missing assistant row for turn");
  }
  return { user: userRow, assistant };
}

async function latestClientTurnKey(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<string | null> {
  const rows = await tx
    .select({ clientTurnKey: messages.clientTurnKey })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "user"),
        sql`${messages.clientTurnKey} IS NOT NULL`,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return rows[0]?.clientTurnKey ?? null;
}

function notRetryable(): AppHttpError {
  return new AppHttpError(409, "ATTEMPT_NOT_RETRYABLE", "Attempt cannot be retried");
}

function bumpConversation(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
  nextTitle?: string,
) {
  return tx
    .update(conversations)
    .set(
      nextTitle !== undefined
        ? { title: nextTitle, updatedAt: sql`now()` }
        : { updatedAt: sql`now()` },
    )
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
}

export async function loadTurnRowsAfterExpiry(
  userId: string,
  conversationId: string,
  clientTurnKey: string,
  db: Db,
): Promise<{ user: MessageRecord; assistant: MessageRecord } | null> {
  return db.transaction(async (tx) => {
    const conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    await expireRunningAttemptsInConversation(userId, conversationId, tx);
    return findTurnRowsByClientKey(userId, conversationId, clientTurnKey, tx);
  });
}

export async function admitTurnAttempt(
  userId: string,
  conversationId: string,
  rawInput: AdmitTurnInput,
  db: Db,
  maxChatTurnsPerHour: number,
  options?: { leaseSeconds?: number },
): Promise<AdmitTurnResult> {
  const input = parseAdmitInput(rawInput);
  const leaseSeconds = resolveLeaseSeconds(options?.leaseSeconds);

  return db.transaction(async (tx) => {
    const conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    await expireRunningAttemptsInConversation(userId, conversationId, tx);

    const existing = await findTurnRowsByClientKey(
      userId,
      conversationId,
      input.clientTurnKey,
      tx,
    );
    if (existing) {
      if (existing.user.content !== input.question) {
        throw new AppHttpError(409, "CLIENT_TURN_CONFLICT", "Client turn key already used");
      }
      return {
        outcome: "duplicate" as const,
        turn: mapTurnFromRows(existing.user, existing.assistant),
      };
    }

    if (await hasRunningAssistantSlot(userId, conversationId, tx)) {
      throw new AppHttpError(409, "ATTEMPT_IN_PROGRESS", "An attempt is already in progress");
    }

    const attemptId = randomUUID();
    try {
      await tx.insert(messages).values({
        conversationId,
        userId,
        role: "user",
        content: input.question,
        clientTurnKey: input.clientTurnKey,
        attemptId: null,
        answerStatus: null,
        citations: null,
      });
      await tx.insert(messages).values({
        conversationId,
        userId,
        role: "assistant",
        content: "",
        clientTurnKey: input.clientTurnKey,
        attemptId,
        attemptDeadline: sql`now() + make_interval(secs => ${leaseSeconds})`,
        answerStatus: null,
        citations: null,
      });
    } catch (error) {
      if (uniqueViolationConstraint(error) === RUNNING_ATTEMPT_CONSTRAINT) {
        throw new AppHttpError(409, "ATTEMPT_IN_PROGRESS", "An attempt is already in progress");
      }
      const raced = await findTurnRowsByClientKey(
        userId,
        conversationId,
        input.clientTurnKey,
        tx,
      );
      if (raced) {
        if (raced.user.content !== input.question) {
          throw new AppHttpError(409, "CLIENT_TURN_CONFLICT", "Client turn key already used");
        }
        return {
          outcome: "duplicate" as const,
          turn: mapTurnFromRows(raced.user, raced.assistant),
        };
      }
      rethrowIfUniqueViolation(error);
    }

    await consumeChatTurnHourQuota(userId, maxChatTurnsPerHour, tx);

    const nextTitle = isDefaultConversationTitle(conversation.title)
      ? shortConversationTitleFromQuestion(input.question)
      : undefined;
    await bumpConversation(userId, conversationId, tx, nextTitle);

    const created = await findTurnRowsByClientKey(
      userId,
      conversationId,
      input.clientTurnKey,
      tx,
    );
    if (!created) {
      throw new AppHttpError(500, "INTERNAL_ERROR", "Failed to admit turn");
    }
    return {
      outcome: "created" as const,
      turn: mapTurnFromRows(created.user, created.assistant),
    };
  });
}

export async function retryTurnAttempt(
  userId: string,
  conversationId: string,
  rawInput: RetryTurnInput,
  db: Db,
  maxChatTurnsPerHour: number,
  options?: { leaseSeconds?: number },
): Promise<RetryTurnResult> {
  const input = parseRetryInput(rawInput);
  const leaseSeconds = resolveLeaseSeconds(options?.leaseSeconds);

  return db.transaction(async (tx) => {
    const conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    await expireRunningAttemptsInConversation(userId, conversationId, tx);

    const existing = await findTurnRowsByClientKey(
      userId,
      conversationId,
      input.clientTurnKey,
      tx,
    );
    if (!existing || existing.assistant.answerStatus !== "interrupted" || !existing.assistant.attemptId) {
      throw notRetryable();
    }

    const latestKey = await latestClientTurnKey(userId, conversationId, tx);
    if (latestKey !== input.clientTurnKey || (await hasRunningAssistantSlot(userId, conversationId, tx))) {
      throw notRetryable();
    }

    const priorAttemptId = existing.assistant.attemptId;
    await lockConversationMessages(userId, conversationId, tx);

    const newAttemptId = randomUUID();
    let updated: MessageRecord[];
    try {
      updated = await tx
        .update(messages)
        .set({
          attemptId: newAttemptId,
          attemptDeadline: sql`now() + make_interval(secs => ${leaseSeconds})`,
          content: "",
          citations: null,
          answerStatus: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(messages.id, existing.assistant.id),
            eq(messages.userId, userId),
            eq(messages.attemptId, priorAttemptId),
            eq(messages.answerStatus, "interrupted"),
          ),
        )
        .returning();
    } catch (error) {
      if (uniqueViolationConstraint(error) === RUNNING_ATTEMPT_CONSTRAINT) {
        throw notRetryable();
      }
      throw error;
    }

    if (updated.length === 0) {
      throw notRetryable();
    }

    await consumeChatTurnHourQuota(userId, maxChatTurnsPerHour, tx);

    await bumpConversation(userId, conversationId, tx);

    const refreshed = await findTurnRowsByClientKey(
      userId,
      conversationId,
      input.clientTurnKey,
      tx,
    );
    if (!refreshed) {
      throw new AppHttpError(500, "INTERNAL_ERROR", "Failed to retry turn");
    }
    return { turn: mapTurnFromRows(refreshed.user, refreshed.assistant) };
  });
}

export async function interruptCurrentAttempt(
  userId: string,
  conversationId: string,
  attemptId: string,
  tx: DbOrTx,
): Promise<boolean> {
  const updated = await tx
    .update(messages)
    .set({ answerStatus: "interrupted", content: "", citations: null, updatedAt: sql`now()` })
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.attemptId, attemptId),
        eq(messages.role, "assistant"),
        isNull(messages.answerStatus),
        sql`${messages.attemptDeadline} > now()`,
      ),
    )
    .returning({ id: messages.id });
  if (updated.length > 0) {
    await bumpConversation(userId, conversationId, tx);
    return true;
  }
  return false;
}

export async function cancelTurnAttempt(
  userId: string,
  conversationId: string,
  attemptId: string,
  db: Db,
): Promise<void> {
  await db.transaction(async (tx) => {
    const conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    await expireRunningAttemptsInConversation(userId, conversationId, tx);
    await lockConversationMessages(userId, conversationId, tx);

    const updated = await tx
      .update(messages)
      .set({ answerStatus: "interrupted", updatedAt: sql`now()` })
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.conversationId, conversationId),
          eq(messages.attemptId, attemptId),
          eq(messages.role, "assistant"),
          isNull(messages.answerStatus),
          sql`${messages.attemptDeadline} > now()`,
        ),
      )
      .returning({ id: messages.id });

    if (updated.length === 0) {
      throw new AppHttpError(409, "ATTEMPT_NOT_CURRENT", "Attempt is not current");
    }

    await bumpConversation(userId, conversationId, tx);
  });
}

export async function finalizeAttempt(
  userId: string,
  conversationId: string,
  attemptId: string,
  rawOutcome: FinalizeAttemptOutcome,
  tx: DbOrTx,
): Promise<void> {
  const outcomeParsed = FinalizeAttemptOutcomeSchema.safeParse(rawOutcome);
  if (!outcomeParsed.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", outcomeParsed.error.flatten());
  }
  const outcome = outcomeParsed.data;

  const conversation = await lockConversationForUpdate(userId, conversationId, tx);
  if (!conversation) {
    throw notFoundConversation();
  }
  await lockConversationMessages(userId, conversationId, tx);

  const updated = await tx
    .update(messages)
    .set({
      content: outcome.content,
      citations: outcome.citations,
      answerStatus: outcome.answerStatus,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.attemptId, attemptId),
        eq(messages.role, "assistant"),
        isNull(messages.answerStatus),
        sql`${messages.attemptDeadline} > now()`,
      ),
    )
    .returning({ id: messages.id });

  if (updated.length === 0) {
    throw new AppHttpError(409, "ATTEMPT_NOT_CURRENT", "Attempt is not current");
  }

  await bumpConversation(userId, conversationId, tx);
}
