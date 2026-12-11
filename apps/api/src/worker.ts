import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, createPool } from "./db/index.js";
import { env } from "./config/env.js";
import { createIngestModelProvider } from "./ingest/model-provider.js";
import { createStorageServices } from "./storage/services.js";
import {
  DEFAULT_LEASE_SECONDS,
  QUEUE_VISIBILITY_SECONDS,
  processIngestMessage,
  type IngestWorkerDeps,
} from "./worker/process-ingest.js";

export type IngestWorkerLoopOptions = {
  deps: IngestWorkerDeps;
  receiveVisibilitySeconds?: number;
  maxBatch?: number;
  pollIdleMs?: number;
  isStopping?: () => boolean;
  createAbortSignal?: () => AbortSignal;
};

export async function runIngestWorkerLoop(options: IngestWorkerLoopOptions): Promise<void> {
  const receiveVisibility = options.receiveVisibilitySeconds ?? QUEUE_VISIBILITY_SECONDS;
  const maxBatch = options.maxBatch ?? 4;
  const pollIdleMs = options.pollIdleMs ?? 2_000;

  await options.deps.storage.blobs.ensureContainer();
  await options.deps.storage.ingestQueue.ensureQueue();
  await options.deps.storage.ingestPoisonQueue.ensureQueue();

  for (;;) {
    if (options.isStopping?.()) {
      return;
    }

    let messages;
    try {
      messages = await options.deps.storage.ingestQueue.receiveBatch(maxBatch, receiveVisibility);
    } catch (error) {
      console.error("[ingest-worker] receive failed", error);
      await sleep(pollIdleMs);
      continue;
    }

    if (messages.length === 0) {
      await sleep(pollIdleMs);
      continue;
    }

    for (const message of messages) {
      if (options.isStopping?.()) {
        return;
      }
      const signal = options.createAbortSignal?.();
      try {
        const outcome = await processIngestMessage(options.deps, message, signal);
        const popReceipt = outcome.popReceipt ?? message.popReceipt;
        if (
          (outcome.action === "ack" || outcome.action === "noop_ack") &&
          message.messageId &&
          popReceipt
        ) {
          await options.deps.storage.ingestQueue.acknowledge(message.messageId, popReceipt);
        }
      } catch (error) {
        console.error("[ingest-worker] message failed", error);
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createRuntimeDeps(): IngestWorkerDeps {
  const pool = createPool(env.DATABASE_URL);
  const db = createDb(pool);
  const storage = createStorageServices(env);
  const provider = createIngestModelProvider(env);
  return {
    db,
    storage,
    provider,
    maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
    leaseSeconds: DEFAULT_LEASE_SECONDS,
  };
}

async function main(): Promise<void> {
  let stopping = false;
  let currentAbort: AbortController | null = null;

  const stop = () => {
    stopping = true;
    currentAbort?.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const deps = createRuntimeDeps();
  await runIngestWorkerLoop({
    deps,
    isStopping: () => stopping,
    createAbortSignal: () => {
      currentAbort = new AbortController();
      return currentAbort.signal;
    },
  });
}

const isCliEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntry) {
  main().catch((error) => {
    console.error("[ingest-worker] fatal", error);
    process.exit(1);
  });
}

export { processIngestMessage } from "./worker/process-ingest.js";