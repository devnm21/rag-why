import type { EvidenceCandidate, EvidenceFallbackReason } from "./evidence-gate.js";
import { boundedIncludes, collapseWhitespace, eligibleMarkersInBlock, stripMarkdownDecoration } from "./markers.js";
import {
  parsePipeTable,
  resolveSourceTable,
  type EvidenceHeaderSource,
} from "./table-evidence.js";

export { parsePipeTable } from "./table-evidence.js";

const CONNECTIVES = new Set([
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "of",
  "per",
  "and",
  "or",
  "for",
  "to",
  "in",
  "on",
  "at",
  "by",
  "with",
  "from",
  "this",
  "that",
  "states",
  "shows",
  "listed",
  "as",
  "be",
]);

function headerIndex(headers: string[], name: string): number {
  const target = name.trim();
  return headers.findIndex((header) => header.trim() === target);
}

export function isPipeTableBlock(block: string): boolean {
  const lines = block.split("\n").filter((line) => line.trim());
  if (lines.length < 2) {
    return false;
  }
  return parsePipeTable(block) !== null;
}

export function proseClaimFails(
  block: string,
  marker: number,
  candidate: EvidenceCandidate,
): EvidenceFallbackReason | null {
  const claim = collapseWhitespace(stripMarkdownDecoration(block).replaceAll(`[${marker}]`, " ")).replace(/\s+([.!?])$/, "$1");
  const tokens = claim.split(" ").filter(Boolean);
  let first = -1;
  let last = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!CONNECTIVES.has(tokens[i]?.toLowerCase() ?? "")) {
      first = first < 0 ? i : first;
      last = i;
    }
  }
  if (first < 0) {
    return tokens.some((token) => /\d/.test(token)) ? "wrong_number" : "unsupported_claim";
  }
  const span = tokens.slice(first, last + 1).join(" ");
  if (boundedIncludes(collapseWhitespace(candidate.sourceExcerpt), span)) {
    return null;
  }
  return tokens.slice(first, last + 1).some((token) => /\d/.test(token)) ? "wrong_number" : "unsupported_claim";
}

export function tableBlockFails(
  block: string,
  byMarker: Map<number, EvidenceCandidate>,
  headerSources: readonly EvidenceHeaderSource[] = [],
): EvidenceFallbackReason | null {
  const parsed = parsePipeTable(block);
  if (!parsed?.rows.length) {
    return "unsupported_claim";
  }
  for (const row of parsed.rows) {
    const markers = eligibleMarkersInBlock(row.join(" "));
    if (markers.length !== 1) {
      return markers.length === 0 ? "uncited_claim" : "unsupported_claim";
    }
    const rowMarker = markers[0] ?? 0;
    const candidate = byMarker.get(rowMarker);
    const source = candidate ? resolveSourceTable(candidate, headerSources) : null;
    if (!candidate || !source) {
      return candidate ? "unsupported_claim" : "unsupported_marker";
    }
    if (parsed.headers.some((header) => headerIndex(source.headers, header) < 0)) {
      return "unsupported_claim";
    }
    let matched: string[] | null = null;
    for (const sourceRow of source.rows) {
      let rowOk = true;
      let nonEmpty = false;
      for (let col = 0; col < parsed.headers.length; col += 1) {
        const answer = (row[col] ?? "").split(`[${rowMarker}]`).join("").trim();
        if (!answer) {
          continue;
        }
        nonEmpty = true;
        const sourceIndex = headerIndex(source.headers, parsed.headers[col] ?? "");
        if ((sourceRow[sourceIndex] ?? "").trim() !== answer) {
          rowOk = false;
          break;
        }
      }
      if (rowOk && nonEmpty) {
        if (matched) {
          return "unsupported_claim";
        }
        matched = sourceRow;
      }
    }
    if (!matched) {
      return /\d/.test(row.join(" ")) ? "wrong_number" : "unsupported_claim";
    }
  }
  return null;
}

export function valuesConflict(left: string, right: string): boolean {
  const parse = (value: string) => /^(-?\d+(?:\.\d+)?)\s*([A-Za-z%]*)$/.exec(collapseWhitespace(value));
  const a = parse(left);
  const b = parse(right);
  if (a && b) {
    return Number(a[1]) !== Number(b[1]) || (a[2] ?? "").toLowerCase() !== (b[2] ?? "").toLowerCase();
  }
  return collapseWhitespace(left) !== collapseWhitespace(right);
}
