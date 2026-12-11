import type { ReceivedMessageItem } from "@azure/storage-queue";
import type { DocumentFileKind } from "@rag/shared";
import { extensionFromFilename } from "../documents/filename.js";
import { kindFromExtension } from "../documents/file-kind.js";
import type { Db } from "../db/index.js";
import { extractAndChunk } from "../ingest/extract-and-chunk.js";
import {
  EMBED_BATCH_SIZE,
  embeddingVectorLiteral,
  EmbeddingValidationError,
} from "../ingest/embeddings.js";
import { ExtractionFailedError } from "../ingest/errors.js";
import type { IngestFormat } from "../ingest/types.js";
import type { IngestModelProvider } from "../ingest/model-provider.js";
import { IngestBlobError, readBlobBytesBounded } from "../ingest/read-version-bytes.js";
import { BriefValidationError, buildBriefEvidence } from "../ingest/worker-brief.js";
import { findDocumentForUser, findVersionForUser } from "../repos/documents.js";
import {
  completeIngestVersion,
  hasLiveIngestLease,
  markIngestFailed,
  MAX_INGEST_CLAIM_ATTEMPTS,
  releaseIngestToQueued,
  renewIngestLease,
  tryClaimIngestWork,
  updateIngestProgress,
  type IngestLeaseFence,
} from "../repos/ingest-worker.js";
import type { StorageServices } from "../storage/services.js";
import {
  DocumentIngestMessageSchema,
  IngestPoisonMessageSchema,
  type IngestPoisonMessage,
  parseQueueBody,
} from "../storage/queues.js";

export const DEFAULT_LEASE_SECONDS = 600;
export const DEFER_VISIBILITY_SECONDS = 30;

export type ProcessIngestOutcome =
  | { action: "ack" }
  | { action: "noop_ack" }
  | { action: "defer"; popReceipt: string }
  | { action: "leave" };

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

  let renewInFlight: Promise<boolean> | null = null;
  const renewLeaseOnce = async (): Promise<void> => {
    if (renewInFlight) {
      const ok = await renewInFlight;
      if (!ok) {
        throw new LeaseLostError();
      }
      return;
    }
    renewInFlight = deps.db.transaction(async (tx) =>
      renewIngestLease(fence, tx, deps.leaseSeconds),
    );
    try {
      const ok = await renewInFlight;
      if (!ok) {
        throw new LeaseLostError();
      }
    } finally {
      renewInFlight = null;
    }
  };

  const touchProgress = async (update: Parameters<typeof updateIngestProgress>[1]) => {
    await renewLeaseOnce();
    const progressOk = await deps.db.transaction(async (tx) =>
      updateIngestProgress(fence, update, tx),
    );
    if (!progressOk) {
      throw new LeaseLostError();
    }
  };

  try {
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
        !(await findDocumentForUser(fence.userId, fence.documentId, deps.db))
      ) {
        return { action: "noop_ack" };
      }
      throw error;
    }

    return { action: completion === "document_deleted" ? "noop_ack" : "ack" };
  } catch (error) {
    return handleIngestFailure(deps, fence, claim.attempt, error);
  }
}

class LeaseLostError extends Error {
  constructor() {
    super("Ingest lease lost");
    this.name = "LeaseLostError";
  }
}

function terminalError(classification: string, retryable: boolean, message: string): TerminalIngestError {
  return new TerminalIngestError(classification, retryable, message);
}

class TerminalIngestError extends Error {
  readonly classification: string;
  readonly retryable: boolean;

  constructor(classification: string, retryable: boolean, message: string) {
    super(message);
    this.name = "TerminalIngestError";
    this.classification = classification;
    this.retryable = retryable;
  }
}

async function handleIngestFailure(
  deps: IngestWorkerDeps,
  fence: IngestLeaseFence,
  attempt: number,
  error: unknown,
): Promise<ProcessIngestOutcome> {
  if (error instanceof LeaseLostError) {
    return { action: "leave" };
  }

  const { classification, retryable, message } = classifyIngestError(error);

  if (retryable && attempt < MAX_INGEST_CLAIM_ATTEMPTS) {
    await deps.db.transaction(async (tx) => releaseIngestToQueued(fence, tx));
    return { action: "leave" };
  }

  const failedRetryable = retryable && attempt >= MAX_INGEST_CLAIM_ATTEMPTS;
  await deps.db.transaction(async (tx) =>
    markIngestFailed(
      fence,
      { classification, retryable: failedRetryable, failureMessage: message },
      tx,
    ),
  );

  const poisoned = await publishPoison(deps, {
    userId: fence.userId,
    documentId: fence.documentId,
    versionId: fence.versionId,
    generation: fence.generation,
    classification,
    attempt,
    retryable: failedRetryable,
  });

  return poisoned ? { action: "ack" } : { action: "leave" };
}

function classifyIngestError(error: unknown): {
  classification: string;
  retryable: boolean;
  message: string;
} {
  if (error instanceof ExtractionFailedError) {
    return {
      classification: error.classification,
      retryable: error.retryable,
      message: error.message,
    };
  }
  if (error instanceof IngestBlobError) {
    return {
      classification: error.classification,
      retryable: error.retryable,
      message: error.message,
    };
  }
  if (error instanceof TerminalIngestError) {
    return {
      classification: error.classification,
      retryable: error.retryable,
      message: error.message,
    };
  }
  if (error instanceof EmbeddingValidationError || error instanceof BriefValidationError) {
    return { classification: "provider_validation", retryable: true, message: String(error.message) };
  }
  if (error instanceof Error && (error.message === "aborted" || error.name === "AbortError")) {
    return { classification: "aborted", retryable: true, message: error.message };
  }
  if (error instanceof Error && error.message.includes("Provider HTTP")) {
    return { classification: "provider_http", retryable: true, message: error.message };
  }
  return {
    classification: "ingest_failed",
    retryable: true,
    message: error instanceof Error ? error.message : "Unknown ingest failure",
  };
}

async function publishPoison(
  deps: IngestWorkerDeps,
  message: IngestPoisonMessage,
): Promise<boolean> {
  const parsed = IngestPoisonMessageSchema.safeParse(message);
  if (!parsed.success) {
    return false;
  }
  try {
    await deps.storage.ingestPoisonQueue.publish(parsed.data);
    return true;
  } catch {
    return false;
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
      return "text";
  }
}