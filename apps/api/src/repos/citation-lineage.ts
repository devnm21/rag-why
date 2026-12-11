import type { CitationSnapshot } from "@rag/shared";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "../db/index.js";
import { documentChunks, documentVersions } from "../db/domain-schema.js";

export async function citationsLineageValid(
  userId: string,
  citations: readonly CitationSnapshot[],
  tx: DbOrTx,
): Promise<boolean> {
  for (const citation of citations) {
  if (citation.sourceDeleted) {
      continue;
    }
    const versionRows = await tx
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, citation.versionId),
          eq(documentVersions.documentId, citation.documentId),
          eq(documentVersions.userId, userId),
        ),
      )
      .limit(1);
    if (versionRows.length === 0) {
      return false;
    }
    const chunkRows = await tx
      .select({ sourceExcerpt: documentChunks.sourceExcerpt })
      .from(documentChunks)
      .where(
        and(
          eq(documentChunks.userId, userId),
          eq(documentChunks.documentId, citation.documentId),
          eq(documentChunks.versionId, citation.versionId),
        ),
      );
    const match = chunkRows.find(
      (row) => (row.sourceExcerpt ?? "") === citation.verbatimQuote,
    );
    if (!match) {
      return false;
    }
  }
  return true;
}