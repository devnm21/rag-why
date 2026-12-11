import { assertNever, type SourceLocation } from "@rag/shared";

/** Exact-version file URL. Single helper: open links and the PDF viewer both use it. */
export function exactVersionFileUrl(documentId: string, versionId: string): string {
  return `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/file`;
}

/** Open-source URL for a citation location. PDF gets only the cited page hash. */
export function openSourceUrl(
  documentId: string,
  versionId: string,
  location: SourceLocation,
): string {
  const base = exactVersionFileUrl(documentId, versionId);
  switch (location.kind) {
    case "pdf":
      return `${base}#page=${location.pageStart}`;
    case "markdown":
    case "text":
    case "csv":
      return base;
    default:
      return assertNever(location);
  }
}

function lineWording(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}–${end}`;
}

/** Inspector header location. PDF page count is never part of this string. */
export function formatSourceLocation(location: SourceLocation): string {
  switch (location.kind) {
    case "pdf":
      return location.pageStart === location.pageEnd
        ? `p. ${location.pageStart}`
        : `pp. ${location.pageStart}–${location.pageEnd}`;
    case "markdown": {
      const lines = lineWording(location.lineStart, location.lineEnd);
      const heading = location.heading?.trim();
      return heading ? `${heading} · ${lines}` : lines;
    }
    case "text":
      return lineWording(location.lineStart, location.lineEnd);
    case "csv":
      return location.rowStart === location.rowEnd
        ? `row ${location.rowStart}`
        : `rows ${location.rowStart}–${location.rowEnd}`;
    default:
      return assertNever(location);
  }
}

/** `v2`, or `v2 Active` when a non-blank authoritative currency label is supplied. */
export function formatVersionLabel(
  versionNumber: number,
  currencyLabel?: string,
): string {
  const currency = currencyLabel?.trim();
  return currency ? `v${versionNumber} ${currency}` : `v${versionNumber}`;
}
