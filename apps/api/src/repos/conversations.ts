/**
 * Conversation CRUD and fenced per-turn attempt storage (repository-only orchestration hooks).
 *
 * HTTP: list/create/get/patch/delete — mounted in `routes/conversations.ts`.
 * admitTurnAttempt, retryTurnAttempt, cancelTurnAttempt, and finalizeAttempt are for the next slice;
 * scope document ids are validated then discarded and never persisted.
 * Lock order: conversation `FOR UPDATE` first; message rows `ORDER BY id FOR UPDATE` when mutating;
 * never lock documents here (orchestrator locks documents before finalize).
 */
import { randomUUID } from "node:crypto";
import {
  AdmitTurnInputSchema,
  CONVERSATION_LIST_LIMIT,
  CONVERSATION_TITLE_MAX_LENGTH,
  FinalizeAttemptOutcomeSchema,
  RetryTurnInputSchema,
  type AdmitTurnInput,
  type ConversationDetail,
  type ConversationSummary,
  type ConversationTurn,
  type FinalizeAttemptOutcome,
  type RetryTurnInput,
} from "@rag/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { conversations, messages } from "../db/domain-schema.js";
import { rethrowIfUniqueViolation } from "../http/db-errors.js";
import { AppHttpError } from "../http/errors.js";
import {
  buildConversationDetail,
  mapConversationSummary,
  mapTurnFromRows,
} from "./conversation-presenter.js";

export type ConversationRecord = typeof conversations.$inferSelect;
type MessageRecord = typeof messages.$inferSelect;

const DEFAULT_LEASE_SECONDS = 120;

export async function listConversationsForUser(
  userId: string,
  db: Db,
): Promise<{ conversations: ConversationSummary[]; truncated: boolean }> {
  const rows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(CONVERSATION_LIST_LIMIT + 1);

  const truncated = rows.length > CONVERSATION_LIST_LIMIT;
  const slice = truncated ? rows.slice(0, CONVERSATION_LIST_LIMIT) : rows;
  return {
    conversations: slice.map(mapConversationSummary),
    truncated,
  };
}

export async function createConversationForUser(
  userId: string,
  title: string,
  db: Db,
): Promise<ConversationSummary> {
  const rows = await db
    .insert(conversations)
    .values({ userId, title })
    .returning();
  const row = rows[0];
  if (!row) {
    throw new AppHttpError(500, "INTERNAL_ERROR", "Failed to create conversation");
  }
  return mapConversationSummary(row);
}

export async function updateConversationTitleForUser(
  userId: string,
  conversationId: string,
  title: string,
  db: Db,
): Promise<ConversationSummary> {
  const rows = await db
    .update(conversations)
    .set({ title, updatedAt: sql`now()` })
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .returning();
  const row = rows[0];
  if (!row) {
    throw notFoundConversation();
  }
  return mapConversationSummary(row);
}

export async function deleteConversationForUser(
  userId: string,
  conversationId: string,
  db: Db,
): Promise<void> {
  const rows = await db
    .delete(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .returning({ id: conversations.id });
  if (rows.length === 0) {
    throw notFoundConversation();
  }
}

export async function loadConversationDetailForUser(
  userId: string,
  conversationId: string,
  db: Db,
): Promise<ConversationDetail> {
  return db.transaction(async (tx) => {
    const conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    await expireRunningAttemptsInConversation(userId, conversationId, tx);
    const turns = await loadTurnsForConversation(userId, conversationId, tx);
  return buildConversationDetail(conversation, turns);
  });
}

export async function lockConversationForUpdate(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<ConversationRecord | null> {
  const rows = await tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .for("update")
    .limit(1);
  return rows[0] ?? null;
}

async function expireRunningAttemptsInConversation(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<void> {
  const expired = await tx.execute<{ id: string }>(sql`
    UPDATE messages
    SET answer_status = 'interrupted', updated_at = now()
    WHERE user_id = ${userId}
      AND conversation_id = ${conversationId}
      AND role = 'assistant'
      AND answer_status IS NULL
      AND attempt_deadline <= now()
    RETURNING id
  `);
  if (expired.rows.length > 0) {
    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
  }
}

async function loadTurnsForConversation(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<ConversationTurn[]> {
  const userRows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "user"),
        sql`${messages.clientTurnKey} IS NOT NULL`,
      ),
    )
    .orderBy(messages.createdAt, messages.id);

  const turns: ConversationTurn[] = [];
  for (const userRow of userRows) {
    const assistantRows = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.conversationId, conversationId),
          eq(messages.role, "assistant"),
          eq(messages.clientTurnKey, userRow.clientTurnKey!),
        ),
      )
      .limit(1);
    const assistant = assistantRows[0];
    if (!assistant) {
      throw new AppHttpError(500, "INTERNAL_ERROR", "Missing assistant row for turn");
    }
    turns.push(mapTurnFromRows(userRow, assistant));
  }
  return turns;
}

function notFoundConversation(): AppHttpError {
  return new AppHttpError(404, "NOT_FOUND", "Conversation not found");
}

function resolveLeaseSeconds(leaseSeconds?: number): number {
  if (leaseSeconds === undefined) {
    return DEFAULT_LEASE_SECONDS;
  }
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 0 || leaseSeconds > DEFAULT_LEASE_SECONDS) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Invalid lease duration");
  }
  return leaseSeconds;
}

function parseAdmitInput(raw: AdmitTurnInput): AdmitTurnInput {
  const parsed = AdmitTurnInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", parsed.error.flatten());
  }
  void parsed.data.scopeDocumentIds;
  return parsed.data;
}

function parseRetryInput(raw: RetryTurnInput): RetryTurnInput {
  const parsed = RetryTurnInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed", parsed.error.flatten());
  }
  void parsed.data.scopeDocumentIds;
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

export type AdmitTurnResult = {
  outcome: "created" | "duplicate";
  turn: ConversationTurn;
};

export async function admitTurnAttempt(
  userId: string,
  conversationId: string,
  rawInput: AdmitTurnInput,
  db: Db,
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

    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));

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

export type RetryTurnResult = {
  turn: ConversationTurn;
};

export async function retryTurnAttempt(
  userId: string,
  conversationId: string,
  rawInput: RetryTurnInput,
  db: Db,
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
    if (!existing) {
      throw new AppHttpError(409, "ATTEMPT_NOT_RETRYABLE", "Attempt cannot be retried");
    }

    const { assistant } = existing;
    if (assistant.answerStatus !== "interrupted") {
      throw new AppHttpError(409, "ATTEMPT_NOT_RETRYABLE", "Attempt cannot be retried");
    }

    const priorAttemptId = assistant.attemptId;
    if (!priorAttemptId) {
      throw new AppHttpError(409, "ATTEMPT_NOT_RETRYABLE", "Attempt cannot be retried");
    }

    await tx
      .select()
      .from(messages)
      .where(
        and(eq(messages.userId, userId), eq(messages.conversationId, conversationId)),
      )
      .orderBy(messages.id)
      .for("update");

    const newAttemptId = randomUUID();
    const updated = await tx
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
          eq(messages.id, assistant.id),
          eq(messages.attemptId, priorAttemptId),
          eq(messages.answerStatus, "interrupted"),
        ),
      )
      .returning();

    if (updated.length === 0) {
      throw new AppHttpError(409, "ATTEMPT_NOT_RETRYABLE", "Attempt cannot be retried");
    }

    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));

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

    await tx
      .select()
      .from(messages)
      .where(
        and(eq(messages.userId, userId), eq(messages.conversationId, conversationId)),
      )
      .orderBy(messages.id)
      .for("update");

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

    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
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

  await tx
    .update(conversations)
    .set({ updatedAt: sql`now()` })
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
}

export function normalizeCreateConversationTitle(rawTitle: string | undefined): string {
  if (rawTitle === undefined) {
    return "New chat";
  }
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0) {
    return "New chat";
  }
  if (trimmed.length > CONVERSATION_TITLE_MAX_LENGTH) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Validation failed");
  }
  return trimmed;
}