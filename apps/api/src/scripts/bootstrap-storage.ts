import { BlobServiceClient } from "@azure/storage-blob";
import { QueueServiceClient } from "@azure/storage-queue";
import { loadEnv } from "../config/env.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const connectionString = env.AZURE_STORAGE_CONNECTION_STRING;

  const blobService = BlobServiceClient.fromConnectionString(connectionString);
  await blobService
    .getContainerClient(env.AZURE_STORAGE_CONTAINER_NAME)
    .createIfNotExists();

  const queueService = QueueServiceClient.fromConnectionString(connectionString);
  const queueNames = [
    env.AZURE_INGEST_QUEUE_NAME,
    env.AZURE_INGEST_POISON_QUEUE_NAME,
    env.AZURE_BLOB_DELETE_QUEUE_NAME,
  ];
  for (const queueName of queueNames) {
    await queueService.getQueueClient(queueName).createIfNotExists();
  }

  console.log("[bootstrap-storage] container and queues ready");
}

main().catch((error) => {
  console.error("[bootstrap-storage] failed", error);
  process.exit(1);
});