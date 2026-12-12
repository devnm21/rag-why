/**
 * Conversation CRUD. Attempt lifecycle lives in `conversation-attempts.ts`.
 *
 * Mounted: GET/POST /api/conversations and GET/PATCH/DELETE /api/conversations/:id.
 * The next slice should call admitTurnAttempt, retryTurnAttempt, cancelTurnAttempt,
 * and finalizeAttempt. Do not mount a streaming send route in this module.
 * Detail reads expire a due running attempt before returning turns, then reload
 * the conversation so updatedAt matches the committed clock.
 */
import {
  CONVERSATION_LIST_LIMIT,
  CONVERSATION_TITLE_MAX_LENGTH,
  type ConversationDetail,
  type ConversationSummary,
  type ConversationTurn,
} from "@rag/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { conversations, messages } from "../db/domain-schema.js";
import { AppHttpError } from "../http/errors.js";
import { buildConversationDetail, mapConversationSummary, mapTurnFromRows } from "./conversation-presenter.js";
import {
  isDefaultConversationTitle,
  shortConversationTitleFromQuestion,
} from "./conversation-title.js";
import {
  expireRunningAttemptsInConversation,
  lockConversationForUpdate,
  notFoundConversation,
  type ConversationRecord,
} from "./conversation-lock.js";

export { lockConversationForUpdate } from "./conversation-lock.js";
export {
  admitTurnAttempt,
  cancelTurnAttempt,
  finalizeAttempt,
  interruptCurrentAttempt,
  loadTurnRowsAfterExpiry,
  retryTurnAttempt,
  type AdmitTurnResult,
  type RetryTurnResult,
} from "./conversation-attempts.js";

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
  const untitledIds = slice
    .filter((row) => isDefaultConversationTitle(row.title))
    .map((row) => row.id);

  const firstQuestionByConversationId = new Map<string, string>();
  if (untitledIds.length > 0) {
    const userMessageRows = await db
      .select({
        conversationId: messages.conversationId,
        content: messages.content,
      })
      .from(messages)
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.role, "user"),
          inArray(messages.conversationId, untitledIds),
        ),
      )
      .orderBy(messages.createdAt, messages.id);

    for (const msg of userMessageRows) {
      if (!firstQuestionByConversationId.has(msg.conversationId)) {
        firstQuestionByConversationId.set(msg.conversationId, msg.content);
      }
    }
  }

  return {
    conversations: slice.map((row) => {
      const firstQuestion = firstQuestionByConversationId.get(row.id);
      if (firstQuestion !== undefined && isDefaultConversationTitle(row.title)) {
        return mapConversationSummary({
          ...row,
          title: shortConversationTitleFromQuestion(firstQuestion),
        });
      }
      return mapConversationSummary(row);
    }),
    truncated,
  };
}

export async function createConversationForUser(
  userId: string,
  title: string,
  db: Db,
): Promise<ConversationSummary> {
  const rows = await db.insert(conversations).values({ userId, title }).returning();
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
    let conversation = await lockConversationForUpdate(userId, conversationId, tx);
    if (!conversation) {
      throw notFoundConversation();
    }
    const expired = await expireRunningAttemptsInConversation(userId, conversationId, tx);
    if (expired) {
      const refreshed = await lockConversationForUpdate(userId, conversationId, tx);
      if (!refreshed) {
        throw notFoundConversation();
      }
      conversation = refreshed;
    }
    const turns = await loadTurnsForConversation(userId, conversationId, tx);
    const resolvedConversation =
      isDefaultConversationTitle(conversation.title) && turns.length > 0
        ? {
            ...conversation,
            title: shortConversationTitleFromQuestion(turns[0]!.question),
          }
        : conversation;
    return buildConversationDetail(resolvedConversation, turns);
  });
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
    if (!userRow.clientTurnKey) {
      throw new AppHttpError(500, "INTERNAL_ERROR", "Invalid turn rows");
    }
    const assistantRows = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.conversationId, conversationId),
          eq(messages.role, "assistant"),
          eq(messages.clientTurnKey, userRow.clientTurnKey),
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

export type { ConversationRecord };
