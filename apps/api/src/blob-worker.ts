import { createDb, createPool } from "./db/index.js";
import { env } from "./config/env.js";
import { processBlobDeleteMessage } from "./documents/dispatch.js";
import { createStorageServices } from "./storage/services.js";

const pool = createPool(env.DATABASE_URL);
const db = createDb(pool);
const storage = createStorageServices(env);

async function loop(): Promise<void> {
  try {
    await storage.blobs.ensureContainer();
    await storage.blobDeleteQueue.ensureQueue();
  } catch (error) {
    console.error("[blob-worker] ensure failed", error);
  }

  for (;;) {
    try {
      const messages = await storage.blobDeleteQueue.receiveBatch(8, 60);
      if (messages.length === 0) {
        await sleep(2_000);
        continue;
      }
      for (const message of messages) {
        if (!message.messageText) {
          continue;
        }
        try {
          const outcome = await processBlobDeleteMessage(db, storage, message.messageText);
          if (outcome === "ack" && message.messageId && message.popReceipt) {
            await storage.blobDeleteQueue.acknowledge(message.messageId, message.popReceipt);
          }
        } catch (error) {
          console.error("[blob-worker] message processing failed", error);
        }
      }
    } catch (error) {
      console.error("[blob-worker] receive loop failed", error);
      await sleep(2_000);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

void loop().catch((error) => {
  console.error("[blob-worker] fatal", error);
  process.exit(1);
});