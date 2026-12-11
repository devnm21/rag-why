import { env } from "./config/env.js";

console.log(
  `[rag-why-worker] boilerplate worker entrypoint ready (queue=${env.AZURE_INGEST_QUEUE_NAME})`,
);
