import type { ServerResponse } from "node:http";
import type {
  ChatAcceptedEvent,
  ChatDoneEvent,
  ChatInterruptedEvent,
  ChatProgressEvent,
} from "@rag/shared";

export type SseWriter = {
  writeAccepted(data: ChatAcceptedEvent): Promise<void>;
  writeProgress(data: ChatProgressEvent): Promise<void>;
  writeDone(data: ChatDoneEvent): Promise<void>;
  writeInterrupted(data: ChatInterruptedEvent): Promise<void>;
  startHeartbeat(intervalMs: number): void;
  stop(): void;
  close(): void;
};

export function beginChatSse(res: ServerResponse): SseWriter {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const writeEvent = async (event: string, data: unknown): Promise<void> => {
    if (closed) {
      return;
    }
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const canWrite = res.write(frame);
    if (!canWrite) {
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off("drain", done);
          res.off("close", done);
          resolve();
        };
        res.once("drain", done);
        res.once("close", done);
      });
    }
  };

  res.on("close", () => {
    closed = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  });

  return {
    writeAccepted: (data) => writeEvent("accepted", data),
    writeProgress: (data) => writeEvent("progress", data),
    writeDone: (data) => writeEvent("done", data),
    writeInterrupted: (data) => writeEvent("interrupted", data),
    startHeartbeat(intervalMs) {
      heartbeat = setInterval(() => {
        if (!closed) {
          res.write(": ping\n\n");
        }
      }, intervalMs);
    },
    stop() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    },
    close() {
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (!res.writableEnded) {
        res.end();
      }
    },
  };
}

export function generationBudgetMs(leaseSeconds: number): number {
  const leaseMs = leaseSeconds * 1000;
  if (leaseSeconds >= 6) {
    return Math.max(1000, leaseMs - 5000);
  }
  return Math.max(500, leaseMs - 1000);
}