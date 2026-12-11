import { DocumentIngestMessageSchema, parseQueueBody } from "../storage/queues.js";
import type { IngestQueue } from "../storage/queues.js";

export async function drainIngestMessages(queue: IngestQueue): Promise<
  Array<ReturnType<typeof DocumentIngestMessageSchema.parse>>
> {
  const messages = await queue.receiveBatch(32);
  const parsed = [];
  for (const message of messages) {
    if (!message.messageText) {
      continue;
    }
    const body = parseQueueBody(message.messageText);
    const result = DocumentIngestMessageSchema.safeParse(body);
    if (result.success) {
      parsed.push(result.data);
    }
    if (message.messageId && message.popReceipt) {
      await queue.acknowledge(message.messageId, message.popReceipt);
    }
  }
  return parsed;
}