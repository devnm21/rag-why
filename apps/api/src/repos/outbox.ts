import { and, eq, isNull, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { blobDeletionJobs, documentVersions } from "../db/domain-schema.js";

const ORPHAN_GUARD_MINUTES = 15;

export async function insertUploadOrphanGuard(
  db: Db,
  input: { blobPath: string; versionId: string },
): Promise<string> {
  const dueAt = new Date(Date.now() + ORPHAN_GUARD_MINUTES * 60 * 1000);
  const rows = await db
    .insert(blobDeletionJobs)
    .values({
      blobPath: input.blobPath,
      versionId: input.versionId,
      reason: "upload_orphan_guard",
      dueAt,
    })
    .returning({ id: blobDeletionJobs.id });
  const row = rows[0];
  if (!row) {
    throw new Error("Failed to insert orphan guard");
  }
  return row.id;
}

export async function retireOrphanGuard(
  tx: DbOrTx,
  versionId: string,
): Promise<void> {
  await tx
    .update(blobDeletionJobs)
    .set({ processedAt: sql`now()` })
    .where(
      and(
        eq(blobDeletionJobs.versionId, versionId),
        eq(blobDeletionJobs.reason, "upload_orphan_guard"),
        isNull(blobDeletionJobs.processedAt),
      ),
    );
}

export async function hurryOrphanGuardPurge(db: Db, versionId: string): Promise<void> {
  await db
    .update(blobDeletionJobs)
    .set({ dueAt: sql`now()` })
    .where(
      and(
        eq(blobDeletionJobs.versionId, versionId),
        eq(blobDeletionJobs.reason, "upload_orphan_guard"),
        isNull(blobDeletionJobs.processedAt),
      ),
    );
}

export async function listDueBlobDeletionJobs(tx: Db | DbOrTx, limit: number) {
  return tx
    .select()
    .from(blobDeletionJobs)
    .where(and(isNull(blobDeletionJobs.processedAt), lte(blobDeletionJobs.dueAt, sql`now()`)))
    .limit(limit);
}

export async function markBlobJobProcessed(tx: DbOrTx, jobId: string): Promise<void> {
  await tx
    .update(blobDeletionJobs)
    .set({ processedAt: sql`now()` })
    .where(eq(blobDeletionJobs.id, jobId));
}

export async function recordBlobDeleteFailure(tx: DbOrTx, jobId: string, message: string): Promise<void> {
  await tx
    .update(blobDeletionJobs)
    .set({
      attempts: sql`${blobDeletionJobs.attempts} + 1`,
      lastError: message,
      dueAt: sql`now() + interval '1 minute' * least(10, ${blobDeletionJobs.attempts} + 1)`,
    })
    .where(eq(blobDeletionJobs.id, jobId));
}

export async function findBlobJobById(db: Db, jobId: string) {
  const rows = await db.select().from(blobDeletionJobs).where(eq(blobDeletionJobs.id, jobId)).limit(1);
  return rows[0] ?? null;
}

export async function listUndispatchedIngestVersions(db: Db, limit: number) {
  return db
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      userId: documentVersions.userId,
      ingestGeneration: documentVersions.ingestGeneration,
      ingestDispatchAttempts: documentVersions.ingestDispatchAttempts,
    })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.status, "queued"),
        isNull(documentVersions.ingestDispatchedAt),
        lte(documentVersions.ingestDispatchDueAt, sql`now()`),
      ),
    )
    .limit(limit);
}

export async function markIngestDispatched(
  db: Db,
  versionId: string,
  generation: string,
): Promise<boolean> {
  const rows = await db
    .update(documentVersions)
    .set({ ingestDispatchedAt: sql`now()` })
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.ingestGeneration, generation),
        isNull(documentVersions.ingestDispatchedAt),
      ),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}

export async function recordIngestDispatchFailure(
  db: Db,
  versionId: string,
  generation: string,
  attempts: number,
): Promise<boolean> {
  const backoffMinutes = Math.min(5, Math.max(1, attempts));
  const rows = await db
    .update(documentVersions)
    .set({
      ingestDispatchAttempts: attempts,
      ingestDispatchDueAt: sql`now() + (${backoffMinutes} * interval '1 minute')`,
    })
    .where(
      and(eq(documentVersions.id, versionId), eq(documentVersions.ingestGeneration, generation)),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}