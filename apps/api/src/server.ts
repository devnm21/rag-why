import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { db } from "./db/client.js";
import { startRecoveryInterval } from "./documents/dispatch.js";
import { createStorageServices } from "./storage/services.js";

const storage = createStorageServices(env);
void storage.blobs.ensureContainer();
void storage.ingestQueue.ensureQueue();
void storage.blobDeleteQueue.ensureQueue();

startRecoveryInterval(db, storage);

const app = createApp({ storage });

app.listen(env.PORT, () => {
  console.log(`[rag-why-api] listening on http://localhost:${env.PORT}`);
});
