/**
 * Conversation row lock and bounded attempt expiry.
 *
 * Lock order: a future finalize caller already holds scoped document rows in id order
 * FOR SHARE. This module then locks the owned conversation FOR UPDATE, and message rows
 * ORDER BY id FOR UPDATE when a mutation needs them. It never locks documents.
 * Unit 02 delete locks the document FOR UPDATE, then citing messages ORDER BY id.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/index.js";
import { conversations, messages } from "../db/domain-schema.js";
import { AppHttpError } from "../http/errors.js";

export const DEFAULT_ATTEMPT_LEASE_SECONDS = 120;

export type ConversationRecord = typeof conversations.$inferSelect;

export function notFoundConversation(): AppHttpError {
  return new AppHttpError(404, "NOT_FOUND", "Conversation not found");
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

export async function lockConversationMessages(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<void> {
  await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.conversationId, conversationId)))
    .orderBy(messages.id)
    .for("update");
}

/** Marks this conversation's due running assistant interrupted. One conversation only. */
export async function expireRunningAttemptsInConversation(
  userId: string,
  conversationId: string,
  tx: DbOrTx,
): Promise<boolean> {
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
  if (expired.rows.length === 0) {
    return false;
  }
  await tx
    .update(conversations)
    .set({ updatedAt: sql`now()` })
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
  return true;
}

export function resolveLeaseSeconds(leaseSeconds?: number): number {
  if (leaseSeconds === undefined) {
    return DEFAULT_ATTEMPT_LEASE_SECONDS;
  }
  if (
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds < 0 ||
    leaseSeconds > DEFAULT_ATTEMPT_LEASE_SECONDS
  ) {
    throw new AppHttpError(400, "VALIDATION_ERROR", "Invalid lease duration");
  }
  return leaseSeconds;
}
