import type { Readable } from "node:stream";
import type { BlobStore } from "../storage/blob-store.js";

export async function readBlobBytesBounded(
  blobs: BlobStore,
  blobPath: string,
  sizeBytes: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxBytes) {
    throw new IngestBlobError("oversize_blob", false, "Blob size exceeds upload limit");
  }

  const stream = await blobs.openRange(blobPath, 0, sizeBytes);
  return readStreamBounded(stream, sizeBytes, signal);
}

export class IngestBlobError extends Error {
  readonly classification: string;
  readonly retryable: boolean;

  constructor(classification: string, retryable: boolean, message: string) {
    super(message);
    this.name = "IngestBlobError";
    this.classification = classification;
    this.retryable = retryable;
  }
}

async function readStreamBounded(
  stream: Readable,
  expectedBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;

  const onAbort = () => {
    stream.destroy(new Error("aborted"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    for await (const chunk of stream) {
      if (signal?.aborted) {
        throw new Error("aborted");
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > expectedBytes) {
        throw new IngestBlobError("oversize_blob", false, "Blob read exceeded declared size");
      }
      chunks.push(buf);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  if (total !== expectedBytes) {
    throw new IngestBlobError("blob_size_mismatch", false, "Blob byte count did not match metadata");
  }

  return new Uint8Array(Buffer.concat(chunks));
}