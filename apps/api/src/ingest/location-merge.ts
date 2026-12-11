import { assertNever } from "@rag/shared";
import type { SourceLocation } from "@rag/shared";

export function mergeLocations(a: SourceLocation, b: SourceLocation): SourceLocation {
  if (a.kind !== b.kind) {
    return a;
  }
  switch (a.kind) {
    case "pdf":
      if (b.kind !== "pdf") {
        return a;
      }
      return { kind: "pdf", pageStart: a.pageStart, pageEnd: a.pageEnd };
    case "markdown": {
      if (b.kind !== "markdown") {
        return a;
      }
      const heading = a.heading ?? b.heading;
      const merged: SourceLocation = {
        kind: "markdown",
        lineStart: Math.min(a.lineStart, b.lineStart),
        lineEnd: Math.max(a.lineEnd, b.lineEnd),
      };
      if (heading !== undefined) {
        merged.heading = heading;
      }
      return merged;
    }
    case "text":
      if (b.kind !== "text") {
        return a;
      }
      return {
        kind: "text",
        lineStart: Math.min(a.lineStart, b.lineStart),
        lineEnd: Math.max(a.lineEnd, b.lineEnd),
      };
    case "csv":
      if (b.kind !== "csv") {
        return a;
      }
      return {
        kind: "csv",
        rowStart: Math.min(a.rowStart, b.rowStart),
        rowEnd: Math.max(a.rowEnd, b.rowEnd),
      };
    default:
      return assertNever(a);
  }
}