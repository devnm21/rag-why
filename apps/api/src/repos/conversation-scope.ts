import { and, eq, inArray } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { documentVersions, documents } from "../db/domain-schema.js";
import { AppHttpError } from "../http/errors.js";
import type { HybridScopePin } from "../rag/retriever.js";

function notFound(): AppHttpError {
  return new AppHttpError(404, "NOT_FOUND", "Document not found");
}

function documentsNotReady(): AppHttpError {
  return new AppHttpError(409, "SCOPE_NOT_READY", "Document is not ready");
}

export async function assertScopedDocumentsAskable(
  userId: string,
  scopeDocumentIds: readonly string[],
  db: Db,
): Promise<void> {
  await validateScopedDocumentsAskable(userId, scopeDocumentIds, db);
}

async function validateScopedDocumentsAskable(
  userId: string,
  scopeDocumentIds: readonly string[],
  db: DbOrTx,
): Promise<void> {
  const rows = await db
    .select({
      id: documents.id,
      activeVersionId: documents.activeVersionId,
    })
    .from(documents)
    .where(and(eq(documents.userId, userId), inArray(documents.id, [...scopeDocumentIds])));

  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const documentId of scopeDocumentIds) {
    if (!byId.has(documentId)) {
      throw notFound();
    }
  }

  let anyUnready = false;
  for (const documentId of scopeDocumentIds) {
    const row = byId.get(documentId)!;
    if (!row.activeVersionId) {
      anyUnready = true;
      continue;
    }
    const versions = await db
      .select({ status: documentVersions.status })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, row.activeVersionId),
          eq(documentVersions.documentId, documentId),
          eq(documentVersions.userId, userId),
        ),
      )
      .limit(1);
    const status = versions[0]?.status;
    if (status !== "ready") {
      anyUnready = true;
    }
  }
  if (anyUnready) {
    throw documentsNotReady();
  }
}

export async function pinScopedReadyVersions(
  userId: string,
  scopeDocumentIds: readonly string[],
  tx: DbOrTx,
): Promise<HybridScopePin[]> {
  const pins: HybridScopePin[] = [];
  for (const documentId of scopeDocumentIds) {
    const docRows = await tx
      .select({ activeVersionId: documents.activeVersionId })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .limit(1);
    const activeVersionId = docRows[0]?.activeVersionId;
    if (!activeVersionId) {
      return [];
    }
    const versionRows = await tx
      .select({ id: documentVersions.id, status: documentVersions.status })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, activeVersionId),
          eq(documentVersions.documentId, documentId),
          eq(documentVersions.userId, userId),
        ),
      )
      .limit(1);
    const version = versionRows[0];
    if (!version || version.status !== "ready") {
      return [];
    }
    pins.push({ documentId, versionId: version.id });
  }
  return pins;
}

export async function lockScopedDocumentsForShare(
  userId: string,
  scopeDocumentIds: readonly string[],
  tx: DbOrTx,
): Promise<boolean> {
  const sorted = [...scopeDocumentIds].sort();
  const rows = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.userId, userId), inArray(documents.id, sorted)))
    .orderBy(documents.id)
    .for("share");
  if (rows.length !== sorted.length) {
    return false;
  }
  return true;
}