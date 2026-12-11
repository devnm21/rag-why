import type { AppEnv } from "../config/env.js";
import { type BlobStore, createAzureBlobStore } from "./blob-store.js";
import {
  type BlobDeleteQueue,
  type IngestPoisonQueue,
  type IngestQueue,
  createBlobDeleteQueue,
  createIngestPoisonQueue,
  createIngestQueue,
} from "./queues.js";

export type StorageServices = {
  blobs: BlobStore;
  ingestQueue: IngestQueue;
  ingestPoisonQueue: IngestPoisonQueue;
  blobDeleteQueue: BlobDeleteQueue;
  containerName: string;
};

export function createStorageServices(appEnv: AppEnv, overrides?: Partial<StorageServices>): StorageServices {
  const connectionString = appEnv.AZURE_STORAGE_CONNECTION_STRING;
  const base: StorageServices = {
    blobs: createAzureBlobStore(connectionString, appEnv.AZURE_STORAGE_CONTAINER_NAME),
    ingestQueue: createIngestQueue(connectionString, appEnv.AZURE_INGEST_QUEUE_NAME),
    ingestPoisonQueue: createIngestPoisonQueue(
      connectionString,
      appEnv.AZURE_INGEST_POISON_QUEUE_NAME,
    ),
    blobDeleteQueue: createBlobDeleteQueue(connectionString, appEnv.AZURE_BLOB_DELETE_QUEUE_NAME),
    containerName: appEnv.AZURE_STORAGE_CONTAINER_NAME,
  };
  return { ...base, ...overrides };
}