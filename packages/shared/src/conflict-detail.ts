/**
 * Parses conflict detail from saved assistant markdown and citation markers.
 * Table row order defines left vs right; does not infer from citation array order.
 */
import { z } from "zod";
import { CitationSnapshotSchema } from "./schemas.js";

export const TurnConflictDetailSchema = z.object({
  issue: z.string().min(1),
  left: z.object({
    marker: z.number().int().min(1).max(8),
    value: z.string().min(1),
  }),
  right: z.object({
    marker: z.number().int().min(1).max(8),
    value: z.string().min(1),
  }),
});
export type TurnConflictDetail = z.infer<typeof TurnConflictDetailSchema>;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function parseIssueValueTable(markdown: string): { issue: string; values: [string, string] } | null {
  const lines = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length !== 4) {
    return null;
  }
  const header = lines[0] ?? "";
  const sep = lines[1] ?? "";
  if (!header.startsWith("|") || !sep.includes("---")) {
    return null;
  }
  const headers = header
    .split("|")
    .map((cell) => collapseWhitespace(cell))
    .filter((cell) => cell.length > 0);
  if (headers.length !== 2 || headers[0] !== "Issue" || headers[1] !== "Value") {
    return null;
  }
  const rowA = lines[2] ?? "";
  const rowB = lines[3] ?? "";
  const cellsA = rowA
    .split("|")
    .map((cell) => collapseWhitespace(cell))
    .filter((cell) => cell.length > 0);
  const cellsB = rowB
    .split("|")
    .map((cell) => collapseWhitespace(cell))
    .filter((cell) => cell.length > 0);
  if (cellsA.length !== 2 || cellsB.length !== 2) {
    return null;
  }
  const issueA = cellsA[0] ?? "";
  const issueB = cellsB[0] ?? "";
  if (issueA !== issueB || issueA.length === 0) {
    return null;
  }
  const valueLeft = (cellsA[1] ?? "").replace(/\[\d+\]/g, "").trim();
  const valueRight = (cellsB[1] ?? "").replace(/\[\d+\]/g, "").trim();
  if (!valueLeft || !valueRight) {
    return null;
  }
  return { issue: issueA, values: [valueLeft, valueRight] };
}

function markerFromValueCell(cell: string): number | null {
  const match = cell.match(/\[(\d+)\]\s*$/);
  if (!match) {
    return null;
  }
  const marker = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isInteger(marker) || marker < 1 || marker > 8) {
    return null;
  }
  return marker;
}

export function parseTurnConflictDetail(input: {
  content: string;
  citations: readonly z.infer<typeof CitationSnapshotSchema>[];
}): TurnConflictDetail | null {
  const table = parseIssueValueTable(input.content.trim());
  if (!table) {
    return null;
  }
  const lines = input.content.trim().split("\n").filter((line) => line.trim().length > 0);
  const rowALine = lines[2] ?? "";
  const rowBLine = lines[3] ?? "";
  const valueCellA = (rowALine.split("|").map((cell) => collapseWhitespace(cell)).filter(Boolean)[1] ?? "");
  const valueCellB = (rowBLine.split("|").map((cell) => collapseWhitespace(cell)).filter(Boolean)[1] ?? "");
  const markerLeft = markerFromValueCell(valueCellA);
  const markerRight = markerFromValueCell(valueCellB);
  if (markerLeft === null || markerRight === null || markerLeft === markerRight) {
    return null;
  }
  const byMarker = new Map(input.citations.map((c) => [c.marker, c]));
  if (!byMarker.has(markerLeft) || !byMarker.has(markerRight)) {
    return null;
  }
  const [valueLeft, valueRight] = table.values;
  const parsed = TurnConflictDetailSchema.safeParse({
    issue: table.issue,
    left: { marker: markerLeft, value: valueLeft },
    right: { marker: markerRight, value: valueRight },
  });
  return parsed.success ? parsed.data : null;
}