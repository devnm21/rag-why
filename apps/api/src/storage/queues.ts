import { QueueClient, type ReceivedMessageItem } from "@azure/storage-queue";
import { z } from "zod";

export const DocumentIngestMessageSchema = z.object({
  userId: z.string().min(1),
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  generation: z.string().uuid(),
});
export type DocumentIngestMessage = z.infer<typeof DocumentIngestMessageSchema>;

export const IngestPoisonMessageSchema = z.object({
  userId: z.string().min(1),
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  generation: z.string().uuid(),
  classification: z.string().min(1),
  attempt: z.number().int().nonnegative(),
  retryable: z.boolean(),
});
export type IngestPoisonMessage = z.infer<typeof IngestPoisonMessageSchema>;

export const BlobDeleteMessageSchema = z.object({
  jobId: z.string().uuid(),
});
export type BlobDeleteMessage = z.infer<typeof BlobDeleteMessageSchema>;

export type IngestQueue = {
  ensureQueue(): Promise<void>;
  publish(message: DocumentIngestMessage): Promise<void>;
  receiveBatch(maxMessages: number, visibilityTimeoutSeconds?: number): Promise<ReceivedMessageItem[]>;
  acknowledge(messageId: string, popReceipt: string): Promise<void>;
  renewVisibility(
    messageId: string,
    popReceipt: string,
    messageText: string,
    visibilityTimeoutSeconds: number,
  ): Promise<string>;
  peekLength(): Promise<number>;
};

export type IngestPoisonQueue = {
  ensureQueue(): Promise<void>;
  publish(message: IngestPoisonMessage): Promise<void>;
  receiveBatch(maxMessages: number): Promise<ReceivedMessageItem[]>;
  acknowledge(messageId: string, popReceipt: string): Promise<void>;
};

export type BlobDeleteQueue = {
  ensureQueue(): Promise<void>;
  publish(message: BlobDeleteMessage): Promise<void>;
  receiveBatch(maxMessages: number, visibilityTimeout?: number): Promise<ReceivedMessageItem[]>;
  acknowledge(messageId: string, popReceipt: string): Promise<void>;
  peekLength(): Promise<number>;
};

function createQueueClient(connectionString: string, queueName: string): QueueClient {
  return new QueueClient(connectionString, queueName);
}

export function createIngestQueue(connectionString: string, queueName: string): IngestQueue {
  const client = createQueueClient(connectionString, queueName);
  return {
    async ensureQueue() {
      await client.createIfNotExists();
    },
    async publish(message) {
      await client.sendMessage(JSON.stringify(message));
    },
    async receiveBatch(maxMessages, visibilityTimeoutSeconds) {
      const response = await client.receiveMessages({
        numberOfMessages: maxMessages,
        visibilityTimeout: visibilityTimeoutSeconds,
      });
      return response.receivedMessageItems;
    },
    async acknowledge(messageId, popReceipt) {
      await client.deleteMessage(messageId, popReceipt);
    },
    async renewVisibility(messageId, popReceipt, messageText, visibilityTimeoutSeconds) {
      const response = await client.updateMessage(
        messageId,
        popReceipt,
        messageText,
        visibilityTimeoutSeconds,
      );
      if (!response.popReceipt) {
        throw new Error("Missing pop receipt from queue update");
      }
      return response.popReceipt;
    },
    async peekLength() {
      const props = await client.getProperties();
      return props.approximateMessagesCount ?? 0;
    },
  };
}

export function createIngestPoisonQueue(connectionString: string, queueName: string): IngestPoisonQueue {
  const client = createQueueClient(connectionString, queueName);
  return {
    async ensureQueue() {
      await client.createIfNotExists();
    },
    async publish(message) {
      await client.sendMessage(JSON.stringify(message));
    },
    async receiveBatch(maxMessages) {
      const response = await client.receiveMessages({ numberOfMessages: maxMessages });
      return response.receivedMessageItems;
    },
    async acknowledge(messageId, popReceipt) {
      await client.deleteMessage(messageId, popReceipt);
    },
  };
}

export function createBlobDeleteQueue(connectionString: string, queueName: string): BlobDeleteQueue {
  const client = createQueueClient(connectionString, queueName);
  return {
    async ensureQueue() {
      await client.createIfNotExists();
    },
    async publish(message) {
      await client.sendMessage(JSON.stringify(message));
    },
    async receiveBatch(maxMessages, visibilityTimeout) {
      const response = await client.receiveMessages({
        numberOfMessages: maxMessages,
        visibilityTimeout,
      });
      return response.receivedMessageItems;
    },
    async acknowledge(messageId, popReceipt) {
      await client.deleteMessage(messageId, popReceipt);
    },
    async peekLength() {
      const props = await client.getProperties();
      return props.approximateMessagesCount ?? 0;
    },
  };
}

export function parseQueueBody(messageText: string): unknown {
  try {
    return JSON.parse(messageText);
  } catch {
    return JSON.parse(Buffer.from(messageText, "base64").toString("utf8"));
  }
}

export function parseQueueBodyRaw(messageText: string): unknown {
  return JSON.parse(messageText);
}