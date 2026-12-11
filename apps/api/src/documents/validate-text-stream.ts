import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { AppHttpError } from "../http/errors.js";

const CHUNK_SIZE = 64 * 1024;

export async function assertValidUtf8NoNul(tempPath: string): Promise<void> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const handle = await open(tempPath, "r");
  try {
    let offset = 0;
    const stat = await handle.stat();
    while (offset < stat.size) {
      const toRead = Math.min(CHUNK_SIZE, stat.size - offset);
      const buffer = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, offset);
      if (bytesRead <= 0) {
        break;
      }
      const slice = buffer.subarray(0, bytesRead);
      if (slice.includes(0)) {
        throw new AppHttpError(422, "UNSUPPORTED_FILE_TYPE", "File must be valid UTF-8");
      }
      try {
        decoder.decode(slice, { stream: true });
      } catch {
        throw new AppHttpError(422, "UNSUPPORTED_FILE_TYPE", "File must be valid UTF-8");
      }
      offset += bytesRead;
    }
    decoder.decode(new Uint8Array(), { stream: false });
  } finally {
    await handle.close();
  }
}

export async function readPdfHeader(tempPath: string): Promise<string> {
  const handle = await open(tempPath, "r");
  try {
    const header = Buffer.alloc(5);
    await handle.read(header, 0, 5, 0);
    return header.toString("ascii");
  } finally {
    await handle.close();
  }
}