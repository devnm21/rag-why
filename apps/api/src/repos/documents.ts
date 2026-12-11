import { and, eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { documents } from "../db/domain-schema.js";

export type DocumentRecord = typeof documents.$inferSelect;

export async function findDocumentForUser(
  userId: string,
  documentId: string,
  db: Db,
): Promise<DocumentRecord | null> {
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}