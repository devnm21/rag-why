import type { Db } from "../db/index.js";
import {
  findBlobJobById,
  listDueBlobDeletionJobs,
  listUndispatchedIngestVersions,
  markBlobJobProcessed,
  recordBlobDeleteFailure,
} from "../repos/outbox.js";
import type { StorageServices } from "../storage/services.js";
import { BlobDeleteMessageSchema, DocumentIngestMessageSchema, parseQueueBody } from "../storage/queues.js";
import { publishIngestForVersion } from "./publish-ingest.js";

export { publishIngestForVersion };
export type { PublishIngestFn, IngestPublishTarget } from "./publish-ingest.js";

const RECOVERY_BATCH = 20;

export async function runDispatchRecovery(db: Db, storage: StorageServices): Promise<void> {
  try {
    const versions = await listUndispatchedIngestVersions(db, RECOVERY_BATCH);
    for (const version of versions) {
      await publishIngestForVersion(db, storage, version);
    }

    const jobs = await listDueBlobDeletionJobs(db, RECOVERY_BATCH);
    for (const job of jobs) {
      try {
        await storage.blobDeleteQueue.publish({ jobId: job.id });
      } catch (error) {
        await db.transaction(async (tx) => {
          await recordBlobDeleteFailure(tx, job.id, String(error));
        });
      }
    }
  } catch (error) {
    console.error("[dispatch] recovery loop error", error);
  }
}

export function startRecoveryInterval(
  db: Db,
  storage: StorageServices,
  intervalMs = 30_000,
): NodeJS.Timeout {
  const timer = setInterval(() => {
    void runDispatchRecovery(db, storage);
  }, intervalMs);
  timer.unref();
  return timer;
}

export async function processBlobDeleteMessage(
  db: Db,
  storage: StorageServices,
  messageText: string,
): Promise<"ack" | "retry"> {
  let parsed: unknown;
  try {
    parsed = parseQueueBody(messageText);
  } catch {
    return "ack";
  }
  const result = BlobDeleteMessageSchema.safeParse(parsed);
  if (!result.success) {
    return "ack";
  }

  const job = await findBlobJobById(db, result.data.jobId);
  if (!job || job.processedAt) {
    return "ack";
  }
  if (job.dueAt > new Date()) {
    return "retry";
  }

  try {
    await storage.blobs.deleteIfExists(job.blobPath);
    await db.transaction(async (tx) => {
      await markBlobJobProcessed(tx, job.id);
    });
    return "ack";
  } catch (error) {
    await db.transaction(async (tx) => {
      await recordBlobDeleteFailure(tx, job.id, String(error));
    });
    return "retry";
  }
}

export function parseIngestMessage(text: string) {
  return DocumentIngestMessageSchema.safeParse(parseQueueBody(text));
}