import { randomUUID } from "node:crypto";
import { CitationSnapshotSchema } from "@rag/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { blobDeletionJobs, documentVersions, documents, messages } from "../db/domain-schema.js";
import { rethrowIfUniqueViolation } from "../http/db-errors.js";
import { AppHttpError } from "../http/errors.js";

export type DocumentRecord = typeof documents.$inferSelect;
export type VersionRecord = typeof documentVersions.$inferSelect;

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

export async function listDocumentsForUser(userId: string, db: Db): Promise<DocumentRecord[]> {
  return db
    .select()
    .from(documents)
    .where(eq(documents.userId, userId))
    .orderBy(desc(documents.updatedAt));
}

export async function listDocumentsByStem(
  userId: string,
  filenameStem: string,
  db: Db,
): Promise<DocumentRecord[]> {
  return db
    .select()
    .from(documents)
    .where(and(eq(documents.userId, userId), eq(documents.filenameStem, filenameStem)))
    .orderBy(desc(documents.updatedAt));
}

export async function listVersionsForDocuments(
  userId: string,
  documentIds: string[],
  db: Db,
): Promise<VersionRecord[]> {
  if (documentIds.length === 0) {
    return [];
  }
  return db
    .select()
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), inArray(documentVersions.documentId, documentIds)));
}

export async function countDocumentsForUser(userId: string, db: DbOrTx): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(documents)
    .where(eq(documents.userId, userId));
  return rows[0]?.count ?? 0;
}

export async function lockUserQuota(userId: string, tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
}

export async function lockDocumentForUpdate(
  userId: string,
  documentId: string,
  tx: DbOrTx,
): Promise<DocumentRecord | null> {
  const rows = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .for("update")
    .limit(1);
  return rows[0] ?? null;
}

export async function findActiveReadySha256(
  userId: string,
  documentId: string,
  activeVersionId: string | null,
  tx: DbOrTx,
): Promise<string | null> {
  if (!activeVersionId) {
    return null;
  }
  const rows = await tx
    .select({ sha256: documentVersions.sha256, status: documentVersions.status })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, userId),
        eq(documentVersions.id, activeVersionId),
        eq(documentVersions.documentId, documentId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row || row.status !== "ready" || !row.sha256) {
    return null;
  }
  return row.sha256;
}

export type InsertVersionInput = {
  id: string;
  documentId: string;
  userId: string;
  versionNumber: number;
  blobPath: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  originalFilename: string;
  pageCount: number | null;
};

export async function insertDocumentWithFirstVersion(
  tx: DbOrTx,
  input: {
    documentId: string;
    userId: string;
    title: string;
    filenameStem: string;
    version: InsertVersionInput;
  },
): Promise<void> {
  await tx.insert(documents).values({
    id: input.documentId,
    userId: input.userId,
    title: input.title,
    filenameStem: input.filenameStem,
  });
  await insertVersionRow(tx, input.version);
}

export async function insertVersionRow(tx: DbOrTx, version: InsertVersionInput): Promise<void> {
  try {
    await tx.insert(documentVersions).values({
      id: version.id,
      documentId: version.documentId,
      userId: version.userId,
      versionNumber: version.versionNumber,
      status: "queued",
      ingestStage: "queued",
      blobPath: version.blobPath,
      sizeBytes: version.sizeBytes,
      mimeType: version.mimeType,
      sha256: version.sha256,
      originalFilename: version.originalFilename,
      pageCount: version.pageCount,
    });
  } catch (error) {
    rethrowIfUniqueViolation(error);
    throw error;
  }
}

export async function nextVersionNumber(
  userId: string,
  documentId: string,
  tx: DbOrTx,
): Promise<number> {
  const rows = await tx
    .select({ max: sql<number>`coalesce(max(${documentVersions.versionNumber}), 0)::int` })
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), eq(documentVersions.documentId, documentId)));
  return (rows[0]?.max ?? 0) + 1;
}

export async function findVersionForUser(
  userId: string,
  documentId: string,
  versionId: string,
  db: Db,
): Promise<VersionRecord | null> {
  const rows = await db
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, userId),
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.id, versionId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function findLatestVersion(
  userId: string,
  documentId: string,
  db: DbOrTx,
): Promise<VersionRecord | null> {
  const rows = await db
    .select()
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), eq(documentVersions.documentId, documentId)))
    .orderBy(desc(documentVersions.versionNumber))
    .limit(1);
  return rows[0] ?? null;
}

export type RetryVersionResult = {
  version: VersionRecord;
  requeued: boolean;
  shouldPublish: boolean;
};

export async function retryFailedVersion(
  userId: string,
  documentId: string,
  versionId: string,
  tx: DbOrTx,
): Promise<RetryVersionResult> {
  const doc = await lockDocumentForUpdate(userId, documentId, tx);
  if (!doc) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }

  const targetRows = await tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, userId),
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.id, versionId),
      ),
    )
    .limit(1);
  if (targetRows.length === 0) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }

  const latest = await findLatestVersion(userId, documentId, tx);
  if (!latest || latest.id !== versionId) {
    throw new AppHttpError(409, "VERSION_NOT_LATEST", "Only the latest version can be retried");
  }

  if (latest.status === "queued" || latest.status === "processing") {
    return {
      version: latest,
      requeued: false,
      shouldPublish: latest.ingestDispatchedAt == null,
    };
  }

  if (latest.status !== "failed" || latest.retryable !== true) {
    throw new AppHttpError(409, "VERSION_NOT_RETRYABLE", "Version cannot be retried");
  }

  const generation = randomUUID();
  const rows = await tx
    .update(documentVersions)
    .set({
      status: "queued",
      ingestStage: "queued",
      ingestGeneration: generation,
      ingestDispatchedAt: null,
      ingestDispatchAttempts: 0,
      ingestDispatchDueAt: sql`now()`,
      failureMessage: null,
      retryable: null,
      processedPages: 0,
      ingestClaimAttempts: 0,
      leaseExpiresAt: null,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.userId, userId),
        eq(documentVersions.documentId, documentId),
      ),
    )
    .returning();
  const updated = rows[0];
  if (!updated) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }
  return { version: updated, requeued: true, shouldPublish: true };
}

export async function deleteDocumentWithCleanup(
  userId: string,
  documentId: string,
  tx: DbOrTx,
): Promise<{ jobIds: string[] }> {
  const doc = await lockDocumentForUpdate(userId, documentId, tx);
  if (!doc) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }

  const versions = await tx
    .select()
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), eq(documentVersions.documentId, documentId)));

  const jobIds: string[] = [];
  for (const version of versions) {
    if (!version.blobPath) {
      continue;
    }
    const rows = await tx.execute<{ id: string }>(sql`
      INSERT INTO blob_deletion_jobs (blob_path, version_id, reason, due_at)
      VALUES (${version.blobPath}, ${version.id}, 'document_deleted', now())
      ON CONFLICT (version_id) WHERE processed_at IS NULL AND version_id IS NOT NULL
      DO UPDATE SET
        reason = 'document_deleted',
        due_at = now(),
        blob_path = EXCLUDED.blob_path
      RETURNING id
    `);
    const job = rows.rows[0];
    if (job) {
      jobIds.push(job.id);
    }
  }

  await scrubCitationsForDocument(tx, userId, documentId);

  await tx
    .update(documents)
    .set({ activeVersionId: null })
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));

  await tx.delete(documents).where(and(eq(documents.id, documentId), eq(documents.userId, userId)));

  return { jobIds };
}

async function scrubCitationsForDocument(
  tx: DbOrTx,
  userId: string,
  documentId: string,
): Promise<void> {
  const citationNeedle = JSON.stringify([{ documentId }]);
  const rows = await tx
    .select({ id: messages.id, citations: messages.citations })
    .from(messages)
    .where(
      and(eq(messages.userId, userId), sql`${messages.citations} @> ${citationNeedle}::jsonb`),
    )
    .orderBy(messages.id)
    .for("update");

  for (const row of rows) {
    if (!row.citations || !Array.isArray(row.citations)) {
      continue;
    }
    let changed = false;
    const next = row.citations.map((raw) => {
      const parsed = CitationSnapshotSchema.safeParse(raw);
      if (!parsed.success || parsed.data.documentId !== documentId) {
        return raw;
      }
      if (parsed.data.sourceDeleted === true) {
        return raw;
      }
      changed = true;
      return {
        sourceDeleted: true as const,
        marker: parsed.data.marker,
        documentId: parsed.data.documentId,
        versionId: parsed.data.versionId,
        versionNumber: parsed.data.versionNumber,
        filename: parsed.data.filename,
        title: parsed.data.title,
        location: parsed.data.location,
        extractionSource: parsed.data.extractionSource,
      };
    });
    if (changed) {
      await tx
        .update(messages)
        .set({ citations: next })
        .where(and(eq(messages.id, row.id), eq(messages.userId, userId)));
    }
  }
}