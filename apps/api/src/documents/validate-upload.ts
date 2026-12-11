import type { DocumentFileKind } from "@rag/shared";
import type { AppEnv } from "../config/env.js";
import { AppHttpError } from "../http/errors.js";
import { kindFromExtension } from "./file-kind.js";
import { assertAllowedExtension } from "./filename.js";
import { preflightPdf } from "./pdf-preflight.js";
import { assertValidUtf8NoNul, readPdfHeader } from "./validate-text-stream.js";

export type ValidatedUpload = {
  kind: DocumentFileKind;
  ext: string;
  mimeType: string;
  pageCount: number | null;
};

export async function validateUploadedFile(
  tempPath: string,
  filename: string,
  appEnv: AppEnv,
): Promise<ValidatedUpload> {
  const ext = assertAllowedExtension(filename);
  const kind = kindFromExtension(ext);

  if (kind === "pdf") {
    const header = await readPdfHeader(tempPath);
    if (header !== "%PDF-") {
      throw new AppHttpError(422, "UNSUPPORTED_FILE_TYPE", "Unsupported file type");
    }
    const pageCount = await preflightPdf(tempPath, appEnv);
    return { kind, ext, mimeType: "application/pdf", pageCount };
  }

  await assertValidUtf8NoNul(tempPath);

  const mimeType =
    kind === "md"
      ? "text/markdown; charset=utf-8"
      : kind === "csv"
        ? "text/csv; charset=utf-8"
        : "text/plain; charset=utf-8";
  return { kind, ext, mimeType, pageCount: null };
}