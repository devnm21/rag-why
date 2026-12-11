import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { db } from "./db/client.js";
import { startRecoveryInterval } from "./documents/dispatch.js";
import { createStorageServices } from "./storage/services.js";

const storage = createStorageServices(env);
void storage.blobs.ensureContainer().catch((error) => {
  console.error("[rag-why-api] blob container ensure failed", error);
});
void storage.ingestQueue.ensureQueue().catch((error) => {
  console.error("[rag-why-api] ingest queue ensure failed", error);
});
void storage.blobDeleteQueue.ensureQueue().catch((error) => {
  console.error("[rag-why-api] blob-delete queue ensure failed", error);
});

startRecoveryInterval(db, storage);

const app = createApp({ storage });

app.listen(env.PORT, () => {
  console.log(`[rag-why-api] listening on http://localhost:${env.PORT}`);
});
