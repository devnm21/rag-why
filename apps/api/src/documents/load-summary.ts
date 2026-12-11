import type { DocumentSummary } from "@rag/shared";
import type { Db } from "../db/index.js";
import {
  findDocumentForUser,
  listDocumentsForUser,
  listVersionsForDocuments,
} from "../repos/documents.js";
import { mapDocumentSummary } from "./summary.js";

export async function loadDocumentSummary(
  userId: string,
  documentId: string,
  db: Db,
): Promise<DocumentSummary | null> {
  const document = await findDocumentForUser(userId, documentId, db);
  if (!document) {
    return null;
  }
  const versions = await listVersionsForDocuments(userId, [documentId], db);
  return mapDocumentSummary(document, versions, document.activeVersionId);
}

export async function loadDocumentSummaries(
  userId: string,
  db: Db,
): Promise<DocumentSummary[]> {
  const docs = await listDocumentsForUser(userId, db);
  const ids = docs.map((d) => d.id);
  const versions = await listVersionsForDocuments(userId, ids, db);
  const byDoc = new Map<string, typeof versions>();
  for (const version of versions) {
    const list = byDoc.get(version.documentId) ?? [];
    list.push(version);
    byDoc.set(version.documentId, list);
  }
  return docs.map((doc) =>
    mapDocumentSummary(doc, byDoc.get(doc.id) ?? [], doc.activeVersionId),
  );
}