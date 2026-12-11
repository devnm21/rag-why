import type { DocumentFileKind } from "@rag/shared";
import { assertNever } from "@rag/shared";

export function mimeTypeForKind(kind: DocumentFileKind): string {
  switch (kind) {
    case "pdf":
      return "application/pdf";
    case "md":
      return "text/markdown; charset=utf-8";
    case "txt":
      return "text/plain; charset=utf-8";
    case "csv":
      return "text/csv; charset=utf-8";
    default:
      return assertNever(kind);
  }
}

export function kindFromExtension(ext: string): DocumentFileKind {
  switch (ext) {
    case "pdf":
      return "pdf";
    case "md":
      return "md";
    case "txt":
      return "txt";
    case "csv":
      return "csv";
    default:
      throw new Error(`Unsupported extension: ${ext}`);
  }
}

function asciiFallbackFilename(filename: string): string {
  const stripped = filename.replace(/[^\x20-\x7E]+/g, "_").replace(/["\\]/g, "_");
  return stripped.length > 0 ? stripped : "download";
}

export function contentDisposition(kind: DocumentFileKind, filename: string): string {
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, "%2A");
  const disposition = kind === "pdf" ? "inline" : "attachment";
  const asciiName = asciiFallbackFilename(filename);
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}