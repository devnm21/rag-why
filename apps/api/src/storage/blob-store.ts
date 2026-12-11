import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import {
  BlobServiceClient,
  type BlockBlobClient,
} from "@azure/storage-blob";

export type BlobStore = {
  ensureContainer(): Promise<void>;
  uploadFile(localPath: string, blobPath: string): Promise<void>;
  openRange(blobPath: string, offset: number, count: number): Promise<Readable>;
  deleteIfExists(blobPath: string): Promise<boolean>;
  exists(blobPath: string): Promise<boolean>;
};

export function createAzureBlobStore(connectionString: string, containerName: string): BlobStore {
  const service = BlobServiceClient.fromConnectionString(connectionString);
  const container = service.getContainerClient(containerName);

  async function blockClient(blobPath: string): Promise<BlockBlobClient> {
    return container.getBlockBlobClient(blobPath);
  }

  return {
    async ensureContainer() {
      await container.createIfNotExists();
    },
    async uploadFile(localPath, blobPath) {
      const client = await blockClient(blobPath);
      await client.uploadFile(localPath, {
        blobHTTPHeaders: { blobContentType: "application/octet-stream" },
      });
    },
    async openRange(blobPath, offset, count) {
      const client = await blockClient(blobPath);
      const download = await client.download(offset, count);
      if (!download.readableStreamBody) {
        throw new Error("Missing blob stream");
      }
      const body = download.readableStreamBody;
      if (body && typeof (body as NodeJS.ReadableStream).pipe === "function") {
        return body as Readable;
      }
      return Readable.fromWeb(body as unknown as import("stream/web").ReadableStream);
    },
    async deleteIfExists(blobPath) {
      const client = await blockClient(blobPath);
      const result = await client.deleteIfExists();
      return result.succeeded;
    },
    async exists(blobPath) {
      const client = await blockClient(blobPath);
      return client.exists();
    },
  };
}

/** Test helper: stream from local paths keyed by blob path. */
export function createMemoryBlobStore(): BlobStore & { root: Map<string, string> } {
  const root = new Map<string, string>();
  return {
    root,
    async ensureContainer() {},
    async uploadFile(localPath, blobPath) {
      root.set(blobPath, localPath);
    },
    async openRange(blobPath, offset, count) {
      const local = root.get(blobPath);
      if (!local) {
        throw new Error("Blob not found");
      }
      const stream = createReadStream(local, { start: offset, end: offset + count - 1 });
      return stream;
    },
    async deleteIfExists(blobPath) {
      return root.delete(blobPath);
    },
    async exists(blobPath) {
      return root.has(blobPath);
    },
  };
}