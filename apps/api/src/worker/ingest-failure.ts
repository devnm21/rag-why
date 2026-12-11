import { BriefValidationError } from "../ingest/worker-brief.js";
import { EmbeddingValidationError } from "../ingest/embeddings.js";
import { ExtractionFailedError } from "../ingest/errors.js";
import { IngestBlobError } from "../ingest/read-version-bytes.js";
import { findDocumentForUser, findVersionForUser } from "../repos/documents.js";
import {
  markIngestFailed,
  MAX_INGEST_CLAIM_ATTEMPTS,
  releaseIngestToQueued,
  type IngestLeaseFence,
} from "../repos/ingest-worker.js";
import { IngestPoisonMessageSchema, type IngestPoisonMessage } from "../storage/queues.js";
import type { IngestWorkerDeps, ProcessIngestOutcome } from "./process-ingest.js";

export class LeaseLostError extends Error {
  constructor() {
    super("Ingest lease lost");
    this.name = "LeaseLostError";
  }
}

export class TerminalIngestError extends Error {
  readonly classification: string;
  readonly retryable: boolean;

  constructor(classification: string, retryable: boolean, message: string) {
    super(message);
    this.name = "TerminalIngestError";
    this.classification = classification;
    this.retryable = retryable;
  }
}

export function terminalError(
  classification: string,
  retryable: boolean,
  message: string,
): TerminalIngestError {
  return new TerminalIngestError(classification, retryable, message);
}

export async function handleIngestFailure(
  deps: IngestWorkerDeps,
  fence: IngestLeaseFence,
  attempt: number,
  error: unknown,
  popReceipt: string,
): Promise<ProcessIngestOutcome> {
  if (error instanceof LeaseLostError) {
    if (await ingestTargetDeleted(deps, fence)) {
      return { action: "noop_ack", popReceipt };
    }
    return { action: "leave", popReceipt };
  }

  if (error instanceof Error && (error.message === "aborted" || error.name === "AbortError")) {
    if (await ingestTargetDeleted(deps, fence)) {
      return { action: "noop_ack", popReceipt };
    }
    await deps.db.transaction(async (tx) => releaseIngestToQueued(fence, tx));
    return { action: "leave", popReceipt };
  }

  const { classification, retryable, message } = classifyIngestError(error);

  if (retryable && attempt < MAX_INGEST_CLAIM_ATTEMPTS) {
    await deps.db.transaction(async (tx) => releaseIngestToQueued(fence, tx));
    return { action: "leave", popReceipt };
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

  return poisoned ? { action: "ack", popReceipt } : { action: "leave", popReceipt };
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
  if (error instanceof Error && error.message.includes("Provider HTTP")) {
    return { classification: "provider_http", retryable: true, message: error.message };
  }
  return {
    classification: "ingest_failed",
    retryable: true,
    message: error instanceof Error ? error.message : "Unknown ingest failure",
  };
}

export async function publishPoison(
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

export async function ingestTargetDeleted(
  deps: IngestWorkerDeps,
  fence: IngestLeaseFence,
): Promise<boolean> {
  const doc = await findDocumentForUser(fence.userId, fence.documentId, deps.db);
  if (!doc) {
    return true;
  }
  const version = await findVersionForUser(
    fence.userId,
    fence.documentId,
    fence.versionId,
    deps.db,
  );
  return version == null;
}
