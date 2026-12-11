import type { CitationSnapshot } from "@rag/shared";

export type ConflictPair = {
  issue: string;
  left: { marker: number; value: string };
  right: { marker: number; value: string };
};

/**
 * Extract a canonical conflict pair only when the authenticated detail for
 * that message actually supplies one. The current shared
 * `ConversationDetailSchema` has no such field, so in practice this returns
 * null and "Inspect both" is not shown. Never inferred from the first two
 * markers; both markers must exist on the message's validated citations.
 */
export function extractConflictPair(
  rawTurn: unknown,
  citations: readonly CitationSnapshot[],
): ConflictPair | null {
  if (rawTurn === null || typeof rawTurn !== "object") {
    return null;
  }
  const candidate = (rawTurn as Record<string, unknown>)["conflictPair"];
  if (candidate === null || typeof candidate !== "object") {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  const issue = record["issue"];
  const left = readSide(record["left"]);
  const right = readSide(record["right"]);
  if (typeof issue !== "string" || issue.trim() === "" || left === null || right === null) {
    return null;
  }
  const markers = new Set(citations.map((citation) => citation.marker));
  if (!markers.has(left.marker) || !markers.has(right.marker)) {
    return null;
  }
  return { issue, left, right };
}

function readSide(value: unknown): { marker: number; value: string } | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const marker = record["marker"];
  const sideValue = record["value"];
  if (typeof marker !== "number" || !Number.isInteger(marker) || marker < 1 || marker > 8) {
    return null;
  }
  if (typeof sideValue !== "string" || sideValue.trim() === "") {
    return null;
  }
  return { marker, value: sideValue };
}

/** Currency label for a citation, or undefined when the active version is unknown. */
export function currencyLabelFor(
  citationVersionId: string,
  activeVersionId: string | null | undefined,
): string | undefined {
  if (activeVersionId === null || activeVersionId === undefined || activeVersionId === "") {
    return undefined;
  }
  return citationVersionId === activeVersionId ? "Active" : "Superseded";
}
