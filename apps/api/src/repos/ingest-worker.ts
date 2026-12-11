import { SourceLocationSchema, type IngestStage } from "@rag/shared";
import { and, eq, or, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/index.js";
import { documentChunks, documentVersions, documents } from "../db/domain-schema.js";
import { lockDocumentForUpdate, type VersionRecord } from "./documents.js";

export const MAX_INGEST_CLAIM_ATTEMPTS = 3;

export type IngestClaimResult =
  | { outcome: "claimed"; attempt: number; version: VersionRecord }
  | { outcome: "not_claimed" };

export async function hasLiveIngestLease(
  userId: string,
  documentId: string,
  versionId: string,
  generation: string,
  db: DbOrTx,
): Promise<boolean> {
  const rows = await db.execute<{ live: boolean }>(sql`
    SELECT (status = 'processing' AND lease_expires_at > now()) AS live
    FROM document_versions
    WHERE user_id = ${userId}
      AND document_id = ${documentId}::uuid
      AND id = ${versionId}::uuid
      AND ingest_generation = ${generation}::uuid
    LIMIT 1
  `);
  return rows.rows[0]?.live === true;
}

export async function tryClaimIngestWork(
  userId: string,
  documentId: string,
  versionId: string,
  generation: string,
  tx: DbOrTx,
  leaseSeconds: number,
): Promise<IngestClaimResult> {
  const doc = await lockDocumentForUpdate(userId, documentId, tx);
  if (!doc) {
    return { outcome: "not_claimed" };
  }

  const locked = await tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, userId),
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.id, versionId),
      ),
    )
    .for("update")
    .limit(1);
  const current = locked[0];
  if (!current || current.ingestGeneration !== generation) {
    return { outcome: "not_claimed" };
  }

  if (current.status === "ready" || current.status === "superseded") {
    return { outcome: "not_claimed" };
  }

  if (current.status === "failed") {
    return { outcome: "not_claimed" };
  }

  if (current.ingestClaimAttempts >= MAX_INGEST_CLAIM_ATTEMPTS) {
    return { outcome: "not_claimed" };
  }

  const eligible =
    current.status === "queued" ||
    (current.status === "processing" &&
      (current.leaseExpiresAt == null || current.leaseExpiresAt <= new Date()));

  if (!eligible) {
    return { outcome: "not_claimed" };
  }

  const nextStage: IngestStage =
    current.status === "queued" ? "extracting" : current.ingestStage;

  const updated = await tx
    .update(documentVersions)
    .set({
      status: "processing",
      ingestStage: nextStage,
      ingestClaimAttempts: sql`${documentVersions.ingestClaimAttempts} + 1`,
      leaseExpiresAt: sql`now() + (${leaseSeconds}::int * interval '1 second')`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.userId, userId),
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.ingestGeneration, generation),
        sql`${documentVersions.ingestClaimAttempts} < ${MAX_INGEST_CLAIM_ATTEMPTS}`,
        or(
          eq(documentVersions.status, "queued"),
          and(
            eq(documentVersions.status, "processing"),
            sql`(${documentVersions.leaseExpiresAt} IS NULL OR ${documentVersions.leaseExpiresAt} <= now())`,
          ),
        ),
      ),
    )
    .returning();

  const claimed = updated[0];
  if (!claimed) {
    return { outcome: "not_claimed" };
  }

  return { outcome: "claimed", attempt: claimed.ingestClaimAttempts, version: claimed };
}

export type IngestLeaseFence = {
  userId: string;
  documentId: string;
  versionId: string;
  generation: string;
  attempt: number;
};

export async function renewIngestLease(
  fence: IngestLeaseFence,
  tx: DbOrTx,
  leaseSeconds: number,
): Promise<boolean> {
  const rows = await tx
    .update(documentVersions)
    .set({
      leaseExpiresAt: sql`now() + (${leaseSeconds}::int * interval '1 second')`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.userId, fence.userId),
        eq(documentVersions.documentId, fence.documentId),
        eq(documentVersions.id, fence.versionId),
        eq(documentVersions.ingestGeneration, fence.generation),
        eq(documentVersions.ingestClaimAttempts, fence.attempt),
        eq(documentVersions.status, "processing"),
        sql`${documentVersions.leaseExpiresAt} > now()`,
      ),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}

export async function updateIngestProgress(
  fence: IngestLeaseFence,
  update: {
    ingestStage?: IngestStage;
    processedPages?: number;
    pageCount?: number | null;
  },
  tx: DbOrTx,
): Promise<boolean> {
  const rows = await tx
    .update(documentVersions)
    .set({
      ...(update.ingestStage ? { ingestStage: update.ingestStage } : {}),
      ...(update.processedPages != null ? { processedPages: update.processedPages } : {}),
      ...(update.pageCount !== undefined ? { pageCount: update.pageCount } : {}),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.userId, fence.userId),
        eq(documentVersions.documentId, fence.documentId),
        eq(documentVersions.id, fence.versionId),
        eq(documentVersions.ingestGeneration, fence.generation),
        eq(documentVersions.ingestClaimAttempts, fence.attempt),
        eq(documentVersions.status, "processing"),
        sql`${documentVersions.leaseExpiresAt} > now()`,
      ),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}

export async function releaseIngestToQueued(
  fence: IngestLeaseFence,
  tx: DbOrTx,
): Promise<boolean> {
  const rows = await tx
    .update(documentVersions)
    .set({
      status: "queued",
      ingestStage: "queued",
      leaseExpiresAt: null,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.userId, fence.userId),
        eq(documentVersions.documentId, fence.documentId),
        eq(documentVersions.id, fence.versionId),
        eq(documentVersions.ingestGeneration, fence.generation),
        eq(documentVersions.ingestClaimAttempts, fence.attempt),
        eq(documentVersions.status, "processing"),
      ),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}

export async function markIngestFailed(
  fence: IngestLeaseFence,
  input: {
    failureMessage: string;
    retryable: boolean;
    classification: string;
  },
  tx: DbOrTx,
): Promise<boolean> {
  const rows = await tx
    .update(documentVersions)
    .set({
      status: "failed",
      ingestStage: "queued",
      leaseExpiresAt: null,
      failureMessage: `${input.classification}: ${input.failureMessage}`,
      retryable: input.retryable,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(documentVersions.userId, fence.userId),
        eq(documentVersions.documentId, fence.documentId),
        eq(documentVersions.id, fence.versionId),
        eq(documentVersions.ingestGeneration, fence.generation),
        eq(documentVersions.ingestClaimAttempts, fence.attempt),
        eq(documentVersions.status, "processing"),
      ),
    )
    .returning({ id: documentVersions.id });
  return rows.length > 0;
}

export type ChunkInsertRow = {
  chunkIndex: number;
  text: string;
  sourceExcerpt: string;
  extractionSource: "verbatim" | "vision_extracted";
  sourceLocation: unknown;
  embedding: string;
};

export type CompleteIngestInput = {
  fence: IngestLeaseFence;
  chunks: ChunkInsertRow[];
  pageCount?: number | null;
  brief: {
    summary: string;
    docType: string;
    statedEffectiveDate: string | null;
    starterQuestions: string[];
  };
};

export async function completeIngestVersion(
  input: CompleteIngestInput,
  tx: DbOrTx,
): Promise<"completed" | "document_deleted"> {
  const doc = await lockDocumentForUpdate(
    input.fence.userId,
    input.fence.documentId,
    tx,
  );
  if (!doc) {
    return "document_deleted";
  }

  const versionRows = await tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, input.fence.userId),
        eq(documentVersions.documentId, input.fence.documentId),
        eq(documentVersions.id, input.fence.versionId),
        eq(documentVersions.ingestGeneration, input.fence.generation),
        eq(documentVersions.ingestClaimAttempts, input.fence.attempt),
        eq(documentVersions.status, "processing"),
        sql`${documentVersions.leaseExpiresAt} > now()`,
      ),
    )
    .for("update")
    .limit(1);
  const version = versionRows[0];
  if (!version) {
    throw new Error("Ingest completion fence mismatch");
  }

  await tx
    .delete(documentChunks)
    .where(
      and(
        eq(documentChunks.userId, input.fence.userId),
        eq(documentChunks.documentId, input.fence.documentId),
        eq(documentChunks.versionId, input.fence.versionId),
      ),
    );

  for (const chunk of input.chunks) {
    SourceLocationSchema.parse(chunk.sourceLocation);
    await tx.insert(documentChunks).values({
      userId: input.fence.userId,
      documentId: input.fence.documentId,
      versionId: input.fence.versionId,
      chunkIndex: chunk.chunkIndex,
      text: chunk.text,
      sourceExcerpt: chunk.sourceExcerpt,
      extractionSource: chunk.extractionSource,
      sourceLocation: chunk.sourceLocation,
      embedding: sql`${chunk.embedding}::vector`,
    });
  }

  let activate = true;
  let previousActiveId: string | null = null;
  if (doc.activeVersionId && doc.activeVersionId !== version.id) {
    const activeRows = await tx
      .select()
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.userId, input.fence.userId),
          eq(documentVersions.documentId, input.fence.documentId),
          eq(documentVersions.id, doc.activeVersionId),
        ),
      )
      .limit(1);
    const active = activeRows[0];
    if (active && active.versionNumber > version.versionNumber) {
      activate = false;
    } else if (active) {
      previousActiveId = active.id;
    }
  }

  const nextStatus = activate ? "ready" : "superseded";
  await tx
    .update(documentVersions)
    .set({
      status: nextStatus,
      ingestStage: "ready",
      leaseExpiresAt: null,
      pageCount: input.pageCount ?? version.pageCount,
      summary: input.brief.summary,
      docType: input.brief.docType,
      statedEffectiveDate: input.brief.statedEffectiveDate,
      starterQuestions: input.brief.starterQuestions,
      completedAt: sql`now()`,
      updatedAt: sql`now()`,
      failureMessage: null,
      retryable: null,
    })
    .where(eq(documentVersions.id, version.id));

  if (activate) {
    if (previousActiveId && previousActiveId !== version.id) {
      await tx
        .update(documentVersions)
        .set({ status: "superseded", updatedAt: sql`now()` })
        .where(
          and(
            eq(documentVersions.id, previousActiveId),
            eq(documentVersions.userId, input.fence.userId),
            eq(documentVersions.documentId, input.fence.documentId),
          ),
        );
    }
    await tx
      .update(documents)
      .set({ activeVersionId: version.id, updatedAt: sql`now()` })
      .where(
        and(eq(documents.id, input.fence.documentId), eq(documents.userId, input.fence.userId)),
      );
  }

  return "completed";
}