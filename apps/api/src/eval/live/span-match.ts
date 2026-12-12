import type { SourceLocation } from "@rag/shared";
import { normalizeForMatch } from "../dataset/corpus.js";
import type { Question } from "../dataset/schema.js";

export type GoldSpan = Question["goldSpans"][number];

/** A retrieved chunk with the corpus identity of the document version it came from. */
export type RankedChunk = {
  chunkId: string;
  docKey: string;
  version: number;
  location: SourceLocation;
  extractionSource: "verbatim" | "vision_extracted";
  sourceExcerpt: string;
};

export const VISION_TOKEN_COVERAGE = 0.6;
export const VISION_DIGIT_TOKEN_COVERAGE = 0.9;

function range(location: SourceLocation): [number, number] {
  switch (location.kind) {
    case "pdf":
      return [location.pageStart, location.pageEnd];
    case "csv":
      return [location.rowStart, location.rowEnd];
    default:
      return [location.lineStart, location.lineEnd];
  }
}

function locationsOverlap(a: SourceLocation, b: SourceLocation): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  const [aStart, aEnd] = range(a);
  const [bStart, bEnd] = range(b);
  return aStart <= bEnd && bStart <= aEnd;
}

/** Whitespace tokens with Markdown table syntax removed, lowercased, distinct. */
export function matchTokens(text: string): Set<string> {
  const cleaned = normalizeForMatch(text)
    .toLowerCase()
    .replace(/[|*`]/g, " ")
    .replace(/(^|\s)[-:]{2,}(?=\s|$)/g, " ");
  const tokens = new Set<string>();
  for (const raw of cleaned.split(/\s+/)) {
    const token = raw.replace(/^[()[\],;:.]+|[()[\],;:]+$/g, "");
    if (token.length > 0 && token !== "-") {
      tokens.add(token);
    }
  }
  return tokens;
}

function coverage(wanted: Set<string>, have: Set<string>): number {
  if (wanted.size === 0) {
    return 1;
  }
  let hit = 0;
  for (const token of wanted) {
    if (have.has(token)) {
      hit += 1;
    }
  }
  return hit / wanted.size;
}

function visionRelevant(chunk: RankedChunk, span: GoldSpan): boolean {
  const wanted = matchTokens(span.quote);
  const have = matchTokens(chunk.sourceExcerpt);
  const digitWanted = new Set([...wanted].filter((token) => /\d/.test(token)));
  return (
    coverage(wanted, have) >= VISION_TOKEN_COVERAGE &&
    coverage(digitWanted, have) >= VISION_DIGIT_TOKEN_COVERAGE
  );
}

function verbatimRelevant(chunk: RankedChunk, span: GoldSpan): boolean {
  const excerpt = normalizeForMatch(chunk.sourceExcerpt);
  const quote = normalizeForMatch(span.quote);
  if (excerpt.includes(quote)) {
    return true;
  }
  // A quote split across a chunk boundary: at least half of it, from either end, is present.
  const half = Math.ceil(quote.length / 2);
  return excerpt.includes(quote.slice(0, half)) || excerpt.includes(quote.slice(quote.length - half));
}

/** True when the chunk carries (at least half of) the evidence the gold span points at. */
export function chunkRelevantToSpan(chunk: RankedChunk, span: GoldSpan): boolean {
  if (chunk.docKey !== span.doc || chunk.version !== span.version) {
    return false;
  }
  if (!locationsOverlap(chunk.location, span.location)) {
    return false;
  }
  return chunk.extractionSource === "vision_extracted"
    ? visionRelevant(chunk, span)
    : verbatimRelevant(chunk, span);
}

export function chunkRelevantToAny(chunk: RankedChunk, spans: readonly GoldSpan[]): boolean {
  return spans.some((span) => chunkRelevantToSpan(chunk, span));
}
