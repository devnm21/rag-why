import { z } from "zod";

export const ProgressStageSchema = z.enum(["retrieving", "answering", "checking"]);
export type ProgressStage = z.infer<typeof ProgressStageSchema>;

const AcceptedEventSchema = z.object({
  conversationId: z.string(),
  clientTurnKey: z.string(),
  attemptId: z.string(),
});
const ProgressEventSchema = z.object({ stage: ProgressStageSchema });
const DoneEventSchema = z.object({
  conversationId: z.string(),
  clientTurnKey: z.string(),
  attemptId: z.string(),
  status: z.string(),
});
const InterruptedEventSchema = z.object({
  conversationId: z.string(),
  clientTurnKey: z.string(),
  attemptId: z.string(),
});

export type SseAcceptedEvent = { type: "accepted" } & z.infer<typeof AcceptedEventSchema>;
export type SseProgressEvent = { type: "progress"; stage: ProgressStage };
export type SseDoneEvent = { type: "done" } & z.infer<typeof DoneEventSchema>;
export type SseInterruptedEvent = { type: "interrupted" } & z.infer<
  typeof InterruptedEventSchema
>;
/** A known event name whose payload did not match the verified shape. */
export type SseMalformedEvent = { type: "malformed"; event: string };

export type SseParsedEvent =
  | SseAcceptedEvent
  | SseProgressEvent
  | SseDoneEvent
  | SseInterruptedEvent
  | SseMalformedEvent;

/**
 * Incremental Server-Sent Events frame parser. Feed decoded text in chunks
 * of any size; complete frames (blank-line separated) yield parsed events.
 * Only `accepted`, `progress`, `done`, and `interrupted` are consumed.
 * Every other event name (including token/delta events) is ignored.
 * Transport metadata beyond the verified fields is dropped by the schemas.
 */
export class SseFrameParser {
  private buffer = "";

  push(chunk: string): SseParsedEvent[] {
    this.buffer += chunk;
    const events: SseParsedEvent[] = [];
    for (;;) {
      const frame = this.takeFrame();
      if (frame === null) {
        break;
      }
      const parsed = parseFrame(frame);
      if (parsed !== null) {
        events.push(parsed);
      }
    }
    return events;
  }

  /** Parse any buffered trailing frame (used at EOF with no final blank line). */
  flush(): SseParsedEvent[] {
    const frame = this.buffer;
    this.buffer = "";
    if (frame.trim() === "") {
      return [];
    }
    const parsed = parseFrame(frame);
    return parsed === null ? [] : [parsed];
  }

  private takeFrame(): string | null {
    const normalized = this.buffer;
    const lfIndex = normalized.indexOf("\n\n");
    const crlfIndex = normalized.indexOf("\r\n\r\n");
    if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex <= lfIndex)) {
      const frame = normalized.slice(0, crlfIndex);
      this.buffer = normalized.slice(crlfIndex + 4);
      return frame;
    }
    if (lfIndex !== -1) {
      // Tolerate "\r\n\n" produced by mixed line endings.
      if (lfIndex > 0 && normalized[lfIndex - 1] === "\r") {
        const frame = normalized.slice(0, lfIndex - 1);
        this.buffer = normalized.slice(lfIndex + 2);
        return frame;
      }
      const frame = normalized.slice(0, lfIndex);
      this.buffer = normalized.slice(lfIndex + 2);
      return frame;
    }
    return null;
  }
}

function parseFrame(frame: string): SseParsedEvent | null {
  let eventName = "message";
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r\n|\n|\r/)) {
    const line = rawLine;
    if (line === "" || line.startsWith(":")) {
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value.trim();
    } else if (field === "data") {
      dataLines.push(value);
    }
    // id/retry and unknown fields are transport metadata: dropped.
  }

  switch (eventName) {
    case "accepted": {
      const parsed = parseJsonObject(dataLines, AcceptedEventSchema);
      return parsed === null
        ? { type: "malformed", event: eventName }
        : { type: "accepted", ...parsed };
    }
    case "progress": {
      const parsed = parseJsonObject(dataLines, ProgressEventSchema);
      return parsed === null
        ? { type: "malformed", event: eventName }
        : { type: "progress", stage: parsed.stage };
    }
    case "done": {
      const parsed = parseJsonObject(dataLines, DoneEventSchema);
      return parsed === null
        ? { type: "malformed", event: eventName }
        : { type: "done", ...parsed };
    }
    case "interrupted": {
      const parsed = parseJsonObject(dataLines, InterruptedEventSchema);
      return parsed === null
        ? { type: "malformed", event: eventName }
        : { type: "interrupted", ...parsed };
    }
    default:
      return null;
  }
}

function parseJsonObject<T extends z.ZodTypeAny>(
  dataLines: readonly string[],
  schema: T,
): z.infer<T> | null {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(dataLines.join("\n"));
  } catch {
    return null;
  }
  const result = schema.safeParse(parsedJson);
  return result.success ? (result.data as z.infer<T>) : null;
}
