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
  const contentType = req.headers["content-type"];
  if (!contentType || !contentType.toLowerCase().includes("multipart/form-data")) {
    throw new AppHttpError(422, "INVALID_MULTIPART", "Expected multipart form data");
  }

  const maxBytes = appEnv.MAX_UPLOAD_MB * 1024 * 1024;
  const tempPath = join(tmpdir(), `rag-upload-${randomUUID()}`);
  let aborted = false;
  let unlinked = false;

  const unlinkOnce = async () => {
    if (unlinked) {
      return;
    }
    unlinked = true;
    await safeUnlink(tempPath);
  };

  const abortCleanup = async () => {
    aborted = true;
    await unlinkOnce();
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
      void unlinkOnce().finally(() => reject(error));
    };

    const busboy = Busboy({
      headers: req.headers,
      // Busboy emits limit at equality. The extra byte detects an oversized file.
      limits: { files: 1, fields: 0, fileSize: maxBytes + 1 },
    });

    let sawFile = false;
    let filename = "";
    let sizeBytes = 0;
    const hash = createHash("sha256");
    let writeStream: ReturnType<typeof createWriteStream> | null = null;
    let sizeLimited = false;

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
      writeStream.on("error", (err) => fail(err));

      const pumpChunk = (chunk: Buffer) => {
        if (aborted || !writeStream || sizeBytes + chunk.length > maxBytes) {
          return;
        }
        sizeBytes += chunk.length;
        hash.update(chunk);
        const ok = writeStream.write(chunk);
        if (!ok) {
          fileStream.pause();
          writeStream.once("drain", () => fileStream.resume());
        }
      };

      fileStream.on("data", (chunk: Buffer) => {
        if (aborted) {
          fileStream.resume();
          return;
        }
        pumpChunk(chunk);
      });

      fileStream.on("limit", () => {
        sizeLimited = true;
        fileStream.resume();
        fail(new AppHttpError(413, "FILE_TOO_LARGE", "File exceeds upload limit"));
      });

      fileStream.on("end", () => {
        if (writeStream && !writeStream.writableEnded) {
          writeStream.end();
        }
      });

      fileStream.on("error", (err) => fail(err));
    });

    busboy.on("field", () => {
      fail(new AppHttpError(422, "INVALID_MULTIPART", "Unexpected form field"));
    });

    busboy.on("filesLimit", () => {
      fail(new AppHttpError(422, "INVALID_MULTIPART", "Only one file is allowed"));
    });

    busboy.on("error", (err) => {
      if (String(err).includes("Unexpected end of form")) {
        fail(new AppHttpError(422, "INVALID_MULTIPART", "Invalid multipart body"));
        return;
      }
      fail(err);
    });

    busboy.on("finish", () => {
      void (async () => {
        if (sizeLimited) {
          return;
        }
        if (!sawFile) {
          fail(new AppHttpError(422, "MISSING_FILE", "Multipart field file is required"));
          return;
        }
        await new Promise<void>((res, rej) => {
          if (!writeStream) {
            res();
            return;
          }
          if (writeStream.writableFinished) {
            res();
            return;
          }
          writeStream.once("finish", () => res());
          writeStream.once("error", rej);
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
