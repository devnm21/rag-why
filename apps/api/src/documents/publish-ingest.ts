import type { Db } from "../db/index.js";
import {
  markIngestDispatched,
  recordIngestDispatchFailure,
} from "../repos/outbox.js";
import type { StorageServices } from "../storage/services.js";

export type IngestPublishTarget = {
  id: string;
  documentId: string;
  userId: string;
  ingestGeneration: string;
  ingestDispatchAttempts: number;
};

export type PublishIngestFn = (
  db: Db,
  storage: StorageServices,
  version: IngestPublishTarget,
) => Promise<boolean>;

export const publishIngestForVersion: PublishIngestFn = async (db, storage, version) => {
  const payload = {
    userId: version.userId,
    documentId: version.documentId,
    versionId: version.id,
    generation: version.ingestGeneration,
  };
  try {
    await storage.ingestQueue.publish(payload);
    const marked = await markIngestDispatched(db, version.id, version.ingestGeneration);
    return marked;
  } catch (error) {
    const attempts = version.ingestDispatchAttempts + 1;
    await recordIngestDispatchFailure(db, version.id, version.ingestGeneration, attempts);
    console.error("[dispatch] ingest publish failed", error);
    return false;
  }
};