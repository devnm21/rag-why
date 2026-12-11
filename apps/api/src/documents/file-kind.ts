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

export function contentDisposition(kind: DocumentFileKind, filename: string): string {
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, "%2A");
  const disposition = kind === "pdf" ? "inline" : "attachment";
  return `${disposition}; filename*=UTF-8''${encoded}`;
}