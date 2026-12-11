import { randomUUID } from "node:crypto";
import type { DocumentSummary } from "@rag/shared";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { documentVersions, documents } from "../db/domain-schema.js";
import { and, eq, sql } from "drizzle-orm";
import { AppHttpError } from "../http/errors.js";
import {
  countDocumentsForUser,
  findActiveReadySha256,
  insertDocumentWithFirstVersion,
  insertVersionRow,
  lockDocumentForUpdate,
  lockUserQuota,
  nextVersionNumber,
} from "../repos/documents.js";
import { hurryOrphanGuardPurge, insertUploadOrphanGuard, retireOrphanGuard } from "../repos/outbox.js";
import type { StorageServices } from "../storage/services.js";
import { versionBlobPath } from "./blob-path.js";
import { loadDocumentSummary } from "./load-summary.js";
import { clientBasename, normalizeFilenameStem, suggestedTitle } from "./filename.js";
import type { ValidatedUpload } from "./validate-upload.js";
import type { PublishIngestFn } from "./publish-ingest.js";

export type UploadCommitMode =
  | { kind: "new" }
  | { kind: "replacement"; documentId: string };

export async function commitUploadedFile(
  db: Db,
  storage: StorageServices,
  appEnv: AppEnv,
  userId: string,
  tempPath: string,
  filename: string,
  validated: ValidatedUpload,
  sha256: string,
  sizeBytes: number,
  mode: UploadCommitMode,
  publishIngest: PublishIngestFn,
): Promise<{ summary: DocumentSummary; versionId: string; generation: string }> {
  const documentId = mode.kind === "new" ? randomUUID() : mode.documentId;
  const versionId = randomUUID();
  const blobPath = versionBlobPath(userId, documentId, versionId, validated.ext);
  const originalFilename = clientBasename(filename);

  await insertUploadOrphanGuard(db, { blobPath, versionId });

  let blobUploaded = false;
  try {
    await storage.blobs.uploadFile(tempPath, blobPath);
    blobUploaded = true;
  } catch (error) {
    console.error("[upload] blob write failed", error);
    throw new AppHttpError(500, "INTERNAL_ERROR", "Upload failed");
  }

  try {
    await db.transaction(async (tx) => {
    if (mode.kind === "new") {
      await lockUserQuota(userId, tx);
      const count = await countDocumentsForUser(userId, tx);
      if (count >= appEnv.MAX_DOCS_PER_USER) {
        throw new AppHttpError(409, "DOCUMENT_QUOTA_EXCEEDED", "Document quota exceeded");
      }
      const stem = normalizeFilenameStem(filename);
      const title = suggestedTitle(filename);
      await insertDocumentWithFirstVersion(tx, {
        documentId,
        userId,
        title,
        filenameStem: stem,
        version: {
          id: versionId,
          documentId,
          userId,
          versionNumber: 1,
          blobPath,
          sizeBytes,
          mimeType: validated.mimeType,
          sha256,
          originalFilename,
          pageCount: validated.pageCount,
        },
      });
      await retireOrphanGuard(tx, versionId);
      return;
    }

    const doc = await lockDocumentForUpdate(userId, documentId, tx);
    if (!doc) {
      throw new AppHttpError(404, "NOT_FOUND", "Document not found");
    }
    const activeSha = await findActiveReadySha256(userId, documentId, doc.activeVersionId, tx);
    if (activeSha && activeSha === sha256) {
      throw new AppHttpError(409, "UNCHANGED_CONTENT", "Content matches the active version");
    }
    const versionNumber = await nextVersionNumber(userId, documentId, tx);
    await insertVersionRow(tx, {
      id: versionId,
      documentId,
      userId,
      versionNumber,
      blobPath,
      sizeBytes,
      mimeType: validated.mimeType,
      sha256,
      originalFilename,
      pageCount: validated.pageCount,
    });
    await retireOrphanGuard(tx, versionId);
    await tx
      .update(documents)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
    });
  } catch (error) {
    if (blobUploaded && error instanceof AppHttpError && error.status === 404) {
      await hurryOrphanGuardPurge(db, versionId);
    }
    throw error;
  }

  const versionRows = await db
    .select({
      id: documentVersions.id,
      ingestGeneration: documentVersions.ingestGeneration,
      ingestDispatchAttempts: documentVersions.ingestDispatchAttempts,
      documentId: documentVersions.documentId,
      userId: documentVersions.userId,
    })
    .from(documentVersions)
    .where(and(eq(documentVersions.id, versionId), eq(documentVersions.userId, userId)))
    .limit(1);
  const version = versionRows[0];
  if (!version) {
    throw new AppHttpError(500, "INTERNAL_ERROR", "Version missing after upload");
  }

  const summary = await loadDocumentSummary(userId, documentId, db);
  if (!summary) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }

  await publishIngest(db, storage, version);

  return { summary, versionId, generation: version.ingestGeneration };
}