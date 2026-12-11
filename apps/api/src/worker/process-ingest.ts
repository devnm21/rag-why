import type { ReceivedMessageItem } from "@azure/storage-queue";
import { assertNever, type DocumentFileKind } from "@rag/shared";
import { extensionFromFilename } from "../documents/filename.js";
import { kindFromExtension } from "../documents/file-kind.js";
import type { Db } from "../db/index.js";
import { extractAndChunk } from "../ingest/extract-and-chunk.js";
import { EMBED_BATCH_SIZE, embeddingVectorLiteral } from "../ingest/embeddings.js";
import type { IngestFormat } from "../ingest/types.js";
import type { IngestModelProvider } from "../ingest/model-provider.js";
import { readBlobBytesBounded } from "../ingest/read-version-bytes.js";
import { buildBriefEvidence } from "../ingest/worker-brief.js";
import { findVersionForUser } from "../repos/documents.js";
import {
  completeIngestVersion,
  hasLiveIngestLease,
  renewIngestLease,
  tryClaimIngestWork,
  updateIngestProgress,
  type IngestLeaseFence,
} from "../repos/ingest-worker.js";
import type { StorageServices } from "../storage/services.js";
import { DocumentIngestMessageSchema, parseQueueBody } from "../storage/queues.js";
import {
  handleIngestFailure,
  ingestTargetDeleted,
  LeaseLostError,
  publishPoison,
  terminalError,
} from "./ingest-failure.js";

export const QUEUE_VISIBILITY_SECONDS = 30;
export const INGEST_DB_LEASE_SECONDS = 45;
export const INGEST_RENEW_INTERVAL_MS = 10_000;
export const DEFER_VISIBILITY_SECONDS = 30;
/** DB lease seconds for claims and renewals in the ingest worker. */
export const DEFAULT_LEASE_SECONDS = INGEST_DB_LEASE_SECONDS;

export type ProcessIngestOutcome =
  | { action: "ack"; popReceipt?: string }
  | { action: "noop_ack"; popReceipt?: string }
  | { action: "defer"; popReceipt: string }
  | { action: "leave"; popReceipt?: string };

export type IngestWorkerDeps = {
  db: Db;
  storage: StorageServices;
  provider: IngestModelProvider;
  maxUploadBytes: number;
  leaseSeconds: number;
};

export async function processIngestMessage(
  deps: IngestWorkerDeps,
  message: ReceivedMessageItem,
  signal?: AbortSignal,
): Promise<ProcessIngestOutcome> {
  if (!message.messageText || !message.messageId || !message.popReceipt) {
    return { action: "ack" };
  }

  const messageText = message.messageText;
  let parsedBody: unknown;
  try {
    parsedBody = parseQueueBody(messageText);
  } catch {
    return { action: "ack" };
  }

  const parsed = DocumentIngestMessageSchema.safeParse(parsedBody);
  if (!parsed.success) {
    return { action: "ack" };
  }
  const payload = parsed.data;

  const version = await findVersionForUser(
    payload.userId,
    payload.documentId,
    payload.versionId,
    deps.db,
  );
  if (!version) {
    return { action: "ack" };
  }

  if (version.ingestGeneration !== payload.generation) {
    return { action: "noop_ack" };
  }

  if (version.status === "ready" || version.status === "superseded") {
    return { action: "noop_ack" };
  }

  if (version.status === "failed") {
    const poisoned = await publishPoison(deps, {
      userId: payload.userId,
      documentId: payload.documentId,
      versionId: payload.versionId,
      generation: payload.generation,
      classification: version.failureMessage?.split(":")[0] ?? "failed",
      attempt: version.ingestClaimAttempts,
      retryable: version.retryable === true,
    });
    return poisoned ? { action: "ack" } : { action: "leave" };
  }

  const liveLease = await hasLiveIngestLease(
    payload.userId,
    payload.documentId,
    payload.versionId,
    payload.generation,
    deps.db,
  );
  if (liveLease) {
    try {
      const popReceipt = await deps.storage.ingestQueue.renewVisibility(
        message.messageId,
        message.popReceipt,
        messageText,
        DEFER_VISIBILITY_SECONDS,
      );
      return { action: "defer", popReceipt };
    } catch {
      return { action: "leave" };
    }
  }

  const claim = await deps.db.transaction(async (tx) =>
    tryClaimIngestWork(
      payload.userId,
      payload.documentId,
      payload.versionId,
      payload.generation,
      tx,
      deps.leaseSeconds,
    ),
  );

  if (claim.outcome !== "claimed") {
    const stillLive = await hasLiveIngestLease(
      payload.userId,
      payload.documentId,
      payload.versionId,
      payload.generation,
      deps.db,
    );
    if (stillLive) {
      try {
        const popReceipt = await deps.storage.ingestQueue.renewVisibility(
          message.messageId,
          message.popReceipt,
          messageText,
          DEFER_VISIBILITY_SECONDS,
        );
        return { action: "defer", popReceipt };
      } catch {
        return { action: "leave" };
      }
    }
    return { action: "leave" };
  }

  const fence: IngestLeaseFence = {
    userId: payload.userId,
    documentId: payload.documentId,
    versionId: payload.versionId,
    generation: payload.generation,
    attempt: claim.attempt,
  };

  const messageId = message.messageId;
  let popReceipt = message.popReceipt;
  let leaseLost = false;
  let renewInFlight: Promise<boolean> | null = null;

  const renewLeaseOnce = async (): Promise<void> => {
    if (leaseLost) {
      throw new LeaseLostError();
    }
    if (renewInFlight) {
      const ok = await renewInFlight;
      if (!ok) {
        leaseLost = true;
        throw new LeaseLostError();
      }
      return;
    }
    renewInFlight = (async () => {
      try {
        popReceipt = await deps.storage.ingestQueue.renewVisibility(
          messageId,
          popReceipt,
          messageText,
          QUEUE_VISIBILITY_SECONDS,
        );
      } catch {
        return false;
      }
      const dbOk = await deps.db.transaction(async (tx) =>
        renewIngestLease(fence, tx, deps.leaseSeconds),
      );
      return dbOk;
    })();
    try {
      const ok = await renewInFlight;
      if (!ok) {
        leaseLost = true;
        throw new LeaseLostError();
      }
    } finally {
      renewInFlight = null;
    }
  };

  const renewTimer = setInterval(() => {
    renewLeaseOnce().catch(() => {
      leaseLost = true;
    });
  }, INGEST_RENEW_INTERVAL_MS);

  const touchProgress = async (update: Parameters<typeof updateIngestProgress>[1]) => {
    await renewLeaseOnce();
    const progressOk = await deps.db.transaction(async (tx) =>
      updateIngestProgress(fence, update, tx),
    );
    if (!progressOk) {
      leaseLost = true;
      throw new LeaseLostError();
    }
  };

  try {
    await renewLeaseOnce();
    if (!version.blobPath || version.sizeBytes == null) {
      throw terminalError("missing_blob", false, "Version blob metadata missing");
    }

    const bytes = await readBlobBytesBounded(
      deps.storage.blobs,
      version.blobPath,
      version.sizeBytes,
      deps.maxUploadBytes,
      signal,
    );

    const ext = extensionFromFilename(version.originalFilename || "");
    if (!ext) {
      throw terminalError("unsupported_format", false, "Missing file extension");
    }
    let kind: DocumentFileKind;
    try {
      kind = kindFromExtension(ext);
    } catch {
      throw terminalError("unsupported_format", false, "Unsupported file extension");
    }
    const format = ingestFormatForKind(kind);

    await touchProgress({ ingestStage: "extracting" });

    const extraction = await extractAndChunk({
      filename: version.originalFilename,
      bytes,
      format,
      vision: async (visionInput) => {
        await renewLeaseOnce();
        const result = await deps.provider.extractPageImage({
          png: visionInput.png,
          pageNumber: visionInput.pageNumber,
          reason: visionInput.reason,
          inheritedHeaderCells: visionInput.inheritedHeaderCells,
          signal,
        });
        await touchProgress({ processedPages: visionInput.pageNumber });
        return result;
      },
    });

    if (extraction.chunks.length === 0) {
      throw terminalError("empty_extraction", false, "No extractable content");
    }

    await touchProgress({ ingestStage: "chunking", pageCount: extraction.pageCount ?? null });

    await touchProgress({ ingestStage: "embedding" });

    const retrievalTexts = extraction.chunks.map((c) => c.retrievalText);
    const embeddings: number[][] = [];
    for (let i = 0; i < retrievalTexts.length; i += EMBED_BATCH_SIZE) {
      await renewLeaseOnce();
      const batch = retrievalTexts.slice(i, i + EMBED_BATCH_SIZE);
      const embedded = await deps.provider.embed({ texts: batch, signal });
      embeddings.push(...embedded.embeddings);
    }

    await touchProgress({ ingestStage: "briefing" });
    const evidence = buildBriefEvidence(retrievalTexts);
    const brief = await deps.provider.generateBrief({
      filename: version.originalFilename,
      evidence,
      signal,
    });

    await renewLeaseOnce();

    const chunkRows = extraction.chunks.map((chunk, index) => ({
      chunkIndex: chunk.chunkIndex,
      text: chunk.retrievalText,
      sourceExcerpt: chunk.sourceExcerpt,
      extractionSource: chunk.extractionSource,
      sourceLocation: chunk.location,
      embedding: embeddingVectorLiteral(embeddings[index] ?? []),
    }));

    let completion: "completed" | "document_deleted";
    try {
      completion = await deps.db.transaction(async (tx) =>
        completeIngestVersion(
          {
            fence,
            chunks: chunkRows,
            pageCount: extraction.pageCount ?? null,
            brief: {
              summary: brief.summary,
              docType: brief.docType,
              statedEffectiveDate: brief.statedEffectiveDate,
              starterQuestions: [...brief.starterQuestions],
            },
          },
          tx,
        ),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "Ingest completion fence mismatch" &&
        (await ingestTargetDeleted(deps, fence))
      ) {
        return { action: "noop_ack", popReceipt };
      }
      throw error;
    }

    const action = completion === "document_deleted" ? "noop_ack" : "ack";
    return { action, popReceipt };
  } catch (error) {
    return handleIngestFailure(deps, fence, claim.attempt, error, popReceipt);
  } finally {
    clearInterval(renewTimer);
  }
}

function ingestFormatForKind(kind: DocumentFileKind): IngestFormat {
  switch (kind) {
    case "pdf":
      return "pdf";
    case "md":
      return "markdown";
    case "txt":
      return "text";
    case "csv":
      return "csv";
    default:
      return assertNever(kind);
  }
}