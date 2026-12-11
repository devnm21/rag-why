import { open } from "node:fs/promises";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "../http/errors.js";

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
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
  const transport = new pdfjs.PDFDataRangeTransport(fileSize, new Uint8Array());
  transport.requestDataRange = (begin: number, end: number) => {
    void (async () => {
      const length = end - begin;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, begin);
      transport.onDataRange(begin, new Uint8Array(buffer));
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[pdf-preflight] range read failed:", message);
    });
  };

  try {
    const loadingTask = pdfjs.getDocument({
      range: transport,
      disableStream: true,
    });
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    await doc.cleanup();
    await handle.close();

    if (pageCount > appEnv.MAX_PAGES_PER_DOC) {
      throw new AppHttpError(422, "PAGE_LIMIT_EXCEEDED", "PDF exceeds page limit", {
        limit: appEnv.MAX_PAGES_PER_DOC,
      });
    }
    return pageCount;
  } catch (error) {
    await handle.close().catch(() => undefined);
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
    console.error("[pdf-preflight] parse failed:", message);
    throw new AppHttpError(422, "PDF_CORRUPT", "PDF could not be parsed");
  }
}