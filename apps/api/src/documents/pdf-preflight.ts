import { open, type FileHandle } from "node:fs/promises";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "../http/errors.js";

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

async function readRange(handle: FileHandle, begin: number, end: number): Promise<Uint8Array> {
  const length = end - begin;
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, begin + offset);
    if (bytesRead <= 0) {
      throw new Error("Unexpected EOF while reading PDF range");
    }
    offset += bytesRead;
  }
  return new Uint8Array(buffer);
}

export async function preflightPdf(tempPath: string, appEnv: AppEnv): Promise<number> {
  const handle = await open(tempPath, "r");
  const stat = await handle.stat();
  const fileSize = stat.size;

  const header = Buffer.alloc(5);
  await handle.read(header, 0, 5, 0);
  if (header.toString("ascii") !== "%PDF-") {
    await handle.close();
    throw new AppHttpError(422, "PDF_CORRUPT", "PDF could not be parsed");
  }

  const pdfjs = await loadPdfJs();
  let loadingTask: ReturnType<PdfJsModule["getDocument"]> | null = null;
  const transport = new pdfjs.PDFDataRangeTransport(fileSize, new Uint8Array());
  transport.requestDataRange = (begin: number, end: number) => {
    void readRange(handle, begin, end)
      .then((bytes) => {
        transport.onDataRange(begin, bytes);
      })
      .catch((error: unknown) => {
        // A range read failure must tear down the loading task; otherwise pdfjs waits forever.
        loadingTask?.destroy();
        const message = error instanceof Error ? error.message : String(error);
        console.error("[pdf-preflight] range read failed:", message);
      });
  };

  let handleClosed = false;
  const closeHandleOnce = async (): Promise<void> => {
    if (handleClosed) {
      return;
    }
    handleClosed = true;
    await handle.close().catch(() => undefined);
  };

  try {
    loadingTask = pdfjs.getDocument({
      range: transport,
      disableStream: true,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    await doc.cleanup();

    if (pageCount > appEnv.MAX_PAGES_PER_DOC) {
      throw new AppHttpError(422, "PAGE_LIMIT_EXCEEDED", "PDF exceeds page limit", {
        limit: appEnv.MAX_PAGES_PER_DOC,
      });
    }
    return pageCount;
  } catch (error) {
    loadingTask?.destroy();
    if (error instanceof AppHttpError) {
      throw error;
    }
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
    if (name === "PasswordException") {
      throw new AppHttpError(422, "PDF_PASSWORD_PROTECTED", "PDF is password protected");
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) {
      throw new AppHttpError(422, "PDF_PASSWORD_PROTECTED", "PDF is password protected");
    }
    throw new AppHttpError(422, "PDF_CORRUPT", "PDF could not be parsed");
  } finally {
    loadingTask?.destroy();
    await closeHandleOnce();
  }
}