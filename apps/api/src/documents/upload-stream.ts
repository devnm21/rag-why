import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import Busboy from "busboy";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "../http/errors.js";

export type StreamedUpload = {
  tempPath: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
};

export async function streamMultipartFile(
  req: IncomingMessage,
  appEnv: AppEnv,
): Promise<StreamedUpload> {
  const maxBytes = appEnv.MAX_UPLOAD_MB * 1024 * 1024;
  const tempPath = join(tmpdir(), `rag-upload-${randomUUID()}`);
  let aborted = false;

  const abortCleanup = async () => {
    aborted = true;
    await safeUnlink(tempPath);
  };
  req.once("aborted", () => {
    void abortCleanup();
  });
  req.once("close", () => {
    if (!req.complete) {
      void abortCleanup();
    }
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      void safeUnlink(tempPath).finally(() => reject(error));
    };

    const busboy = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: maxBytes },
    });

    let sawFile = false;
    let filename = "";
    let sizeBytes = 0;
    const hash = createHash("sha256");
    let writeStream: ReturnType<typeof createWriteStream> | null = null;

    busboy.on("file", (field, fileStream, info) => {
      if (field !== "file") {
        fileStream.resume();
        fail(new AppHttpError(422, "INVALID_MULTIPART", "Unexpected file field"));
        return;
      }
      if (sawFile) {
        fileStream.resume();
        fail(new AppHttpError(422, "INVALID_MULTIPART", "Only one file is allowed"));
        return;
      }
      sawFile = true;
      filename = info.filename || "upload.bin";
      writeStream = createWriteStream(tempPath);

      fileStream.on("data", (chunk: Buffer) => {
        if (aborted) {
          fileStream.destroy();
          return;
        }
        sizeBytes += chunk.length;
        hash.update(chunk);
        writeStream?.write(chunk);
      });

      fileStream.on("limit", () => {
        fileStream.destroy();
        fail(new AppHttpError(413, "FILE_TOO_LARGE", "File exceeds upload limit"));
      });

      fileStream.on("error", (err) => fail(err));
    });

    busboy.on("error", (err) => fail(err));

    busboy.on("finish", () => {
      void (async () => {
        if (!sawFile) {
          fail(new AppHttpError(422, "MISSING_FILE", "Multipart field file is required"));
          return;
        }
        await new Promise<void>((res, rej) => {
          if (!writeStream) {
            res();
            return;
          }
          writeStream.end(() => res());
          writeStream.on("error", rej);
        });
        if (aborted) {
          fail(new AppHttpError(422, "INVALID_MULTIPART", "Upload aborted"));
          return;
        }
        if (sizeBytes === 0) {
          fail(new AppHttpError(422, "EMPTY_FILE", "File is empty"));
          return;
        }
        settled = true;
        resolve({
          tempPath,
          filename,
          sha256: hash.digest("hex"),
          sizeBytes,
        });
      })().catch(fail);
    });

    req.pipe(busboy);
  });
}

export async function cleanupTempUpload(tempPath: string | undefined): Promise<void> {
  if (tempPath) {
    await safeUnlink(tempPath);
  }
}

async function safeUnlink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // ignore missing temp files
  }
}