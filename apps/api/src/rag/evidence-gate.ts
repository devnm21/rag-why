import {
  CitationSnapshotSchema,
  assertNever,
  type CitationSnapshot,
  type SourceLocation,
} from "@rag/shared";
import { z } from "zod";
import {
  isPipeTableBlock,
  parsePipeTable,
  proseClaimFails,
  tableBlockFails,
  valuesConflict,
} from "./evidence-support.js";
import { resolveSourceTable, type EvidenceHeaderSource } from "./table-evidence.js";
import {
  bodyHasUnsupportedMarker,
  boundedIncludes,
  collapseWhitespace,
  eligibleMarkersInBlock,
  scanBracketNumberTokens,
  stripMarkdownDecoration,
} from "./markers.js";

export const STANDARD_ABSTENTION_MARKDOWN =
  "The selected documents do not contain a supported answer to this question.";

export type EvidenceFallbackReason =
  | "malformed_status"
  | "unsupported_marker"
  | "uncited_claim"
  | "unsupported_claim"
  | "wrong_number"
  | "same_value_conflict"
  | "conflict_unpaired"
  | "abstained_with_markers";

export type ConflictPairing = {
  issue: string;
  left: { marker: number; value: string };
  right: { marker: number; value: string };
};

export type EvidenceCandidate = {
  marker: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  filename: string;
  title: string;
  location: SourceLocation;
  extractionSource: "verbatim" | "vision_extracted";
  sourceExcerpt: string;
  retrievalText: string;
};

export type ReleasedAnswer = {
  status: "answered" | "abstained" | "conflict_flagged";
  markdown: string;
  citations: CitationSnapshot[];
  fallbackReason?: EvidenceFallbackReason;
  conflictPair?: ConflictPairing;
};

function abstain(reason: EvidenceFallbackReason): ReleasedAnswer {
  return { status: "abstained", markdown: STANDARD_ABSTENTION_MARKDOWN, citations: [], fallbackReason: reason };
}

export function assertEvidenceCandidates(candidates: readonly EvidenceCandidate[]): void {
  const markers = new Set<number>();
  const chunkIds = new Set<string>();
  for (const c of candidates) {
    if (c.marker < 1 || c.marker > 8) {
      throw new Error("invalid evidence candidate marker");
    }
    if (markers.has(c.marker)) {
      throw new Error("duplicate evidence candidate marker");
    }
    markers.add(c.marker);
    if (chunkIds.has(c.chunkId)) {
      throw new Error("duplicate evidence candidate chunkId");
    }
    chunkIds.add(c.chunkId);
    if (c.sourceExcerpt.trim().length === 0) {
      throw new Error("empty evidence candidate excerpt");
    }
  }
}

function parseStatusDraft(draft: string): { status: "answered" | "abstained" | "conflict" | null; body: string } {
  let text = draft.charCodeAt(0) === 0xfeff ? draft.slice(1) : draft;
  const lines = text.split("\n");
  const headerIndex = lines.findIndex((line) => line.trim() !== "");
  if (headerIndex < 0) {
    return { status: null, body: "" };
  }
  const header = lines[headerIndex] ?? "";
  const body = lines.slice(headerIndex + 1).join("\n");
  if (header === "STATUS: ANSWERED") {
    return { status: "answered", body };
  }
  if (header === "STATUS: ABSTAINED") {
    return { status: "abstained", body };
  }
  if (header === "STATUS: CONFLICT") {
    return { status: "conflict", body };
  }
  return { status: null, body };
}

function splitAnswerBodyIntoBlocks(body: string): string[] {
  const lines = body.split("\n");
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; ) {
    while (i < lines.length && !lines[i]?.trim()) {
      i += 1;
    }
    if (i >= lines.length) {
      break;
    }
    const line = lines[i] ?? "";
    if (line.startsWith("```") || line.startsWith("~~~")) {
      const fence = line.slice(0, 3);
      const chunk = [line];
      for (i += 1; i < lines.length && !lines[i]?.startsWith(fence); i += 1) {
        chunk.push(lines[i] ?? "");
      }
      if (i < lines.length) {
        chunk.push(lines[i] ?? "");
        i += 1;
      }
      blocks.push(chunk.join("\n"));
      continue;
    }
    const pipeStart = line.includes("|") && /\|\s*[-:]+/.test(lines[i + 1] ?? "");
    if (pipeStart) {
      const chunk: string[] = [];
      for (; i < lines.length && lines[i]?.includes("|"); i += 1) {
        chunk.push(lines[i] ?? "");
      }
      blocks.push(chunk.join("\n"));
      continue;
    }
    const chunk = [line];
    for (i += 1; i < lines.length && lines[i]?.trim() && !lines[i]?.includes("|"); i += 1) {
      chunk.push(lines[i] ?? "");
    }
    blocks.push(chunk.join("\n"));
  }
  return blocks;
}

/** Words allowed in a sentence that only introduces the list that follows. */
const LEAD_IN_MAX_WORDS = 14;

/**
 * True for a short, unbulleted sentence that only announces following items
 * ("The three areas are:"). It must end in a colon, carry no digits, and stay
 * short, so it cannot smuggle in an uncited factual claim.
 */
function isLeadInBlock(block: string): boolean {
  const text = stripMarkdownDecoration(block).trim();
  if (text.length === 0) {
    return true;
  }
  if (!text.endsWith(":")) {
    return false;
  }
  if (/\d/.test(text)) {
    return false;
  }
  return text.split(/\s+/).filter(Boolean).length <= LEAD_IN_MAX_WORDS;
}

/**
 * Splits a list block into one segment per cited line, so each item is
 * validated against its own source. Several items may legitimately cite the
 * same source. Returns null unless every cited line carries exactly one marker
 * and at least one line is cited.
 */
function segmentsByMarker(block: string): string[] | null {
  const segments: string[] = [];
  for (const line of block.split("\n")) {
    const markers = eligibleMarkersInBlock(line);
    if (markers.length === 0) {
      // Continuation of the previous item rather than a new claim.
      if (segments.length > 0) {
        segments[segments.length - 1] = `${segments[segments.length - 1] ?? ""} ${line}`;
        continue;
      }
      // A lead-in line inside the list, before any cited item.
      if (isLeadInBlock(line)) {
        continue;
      }
      return null;
    }
    if (markers.length > 1) {
      return null;
    }
    segments.push(line);
  }
  return segments.length > 0 ? segments : null;
}

function toCitation(candidate: EvidenceCandidate): CitationSnapshot {  return CitationSnapshotSchema.parse({
    sourceDeleted: false,
    marker: candidate.marker,
    documentId: candidate.documentId,
    versionId: candidate.versionId,
    versionNumber: candidate.versionNumber,
    filename: candidate.filename,
    title: candidate.title,
    location: candidate.location,
    extractionSource: candidate.extractionSource,
    verbatimQuote: candidate.sourceExcerpt,
  });
}

export type { EvidenceHeaderSource } from "./table-evidence.js";

function releaseConflict(
  body: string,
  byMarker: Map<number, EvidenceCandidate>,
  headerSources: readonly EvidenceHeaderSource[],
): ReleasedAnswer {
  const blocks = splitAnswerBodyIntoBlocks(body.trim());
  const table = blocks.length === 1 && isPipeTableBlock(blocks[0] ?? "") ? parsePipeTable(blocks[0] ?? "") : null;
  if (
    !table ||
    table.headers.length !== 2 ||
    table.headers[0]?.trim() !== "Issue" ||
    table.headers[1]?.trim() !== "Value" ||
    table.rows.length !== 2
  ) {
    return abstain("conflict_unpaired");
  }
  const [rowA, rowB] = table.rows;
  const issueA = collapseWhitespace((rowA?.[0] ?? "").replace(/\[\d+\]/g, ""));
  const issueB = collapseWhitespace((rowB?.[0] ?? "").replace(/\[\d+\]/g, ""));
  const markersA = eligibleMarkersInBlock((rowA ?? []).join(" "));
  const markersB = eligibleMarkersInBlock((rowB ?? []).join(" "));
  const markerLeft = markersA[0] ?? 0;
  const markerRight = markersB[0] ?? 0;
  const left = byMarker.get(markerLeft);
  const right = byMarker.get(markerRight);
  const valueLeft = collapseWhitespace((rowA?.[1] ?? "").replace(/\[\d+\]/g, ""));
  const valueRight = collapseWhitespace((rowB?.[1] ?? "").replace(/\[\d+\]/g, ""));
  const issueOk = (candidate: EvidenceCandidate) =>
    boundedIncludes(collapseWhitespace(candidate.sourceExcerpt), issueA) ||
    Boolean(
      resolveSourceTable(candidate, headerSources)?.headers.some(
        (header) => collapseWhitespace(header) === issueA,
      ),
    );
  if (
    issueA !== issueB ||
    !issueA ||
    !valueLeft ||
    !valueRight ||
    markersA.length !== 1 ||
    markersB.length !== 1 ||
    markerLeft === markerRight ||
    !left ||
    !right ||
    !issueOk(left) ||
    !issueOk(right) ||
    !boundedIncludes(collapseWhitespace(left.sourceExcerpt), valueLeft) ||
    !boundedIncludes(collapseWhitespace(right.sourceExcerpt), valueRight)
  ) {
    return abstain("conflict_unpaired");
  }
  if (!valuesConflict(valueLeft, valueRight)) {
    return abstain("same_value_conflict");
  }
  return {
    status: "conflict_flagged",
    markdown: [
      "| Issue | Value |",
      "| --- | --- |",
      `| ${issueA} | ${valueLeft} [${markerLeft}] |`,
      `| ${issueA} | ${valueRight} [${markerRight}] |`,
    ].join("\n"),
    citations: [toCitation(left), toCitation(right)],
    conflictPair: { issue: issueA, left: { marker: markerLeft, value: valueLeft }, right: { marker: markerRight, value: valueRight } },
  };
}

function releaseAnswered(
  body: string,
  byMarker: Map<number, EvidenceCandidate>,
  headerSources: readonly EvidenceHeaderSource[],
): ReleasedAnswer {
  const kept: string[] = [];
  const used = new Set<number>();

  const validateProse = (segment: string, marker: number): EvidenceFallbackReason | null => {
    const candidate = byMarker.get(marker);
    if (!candidate) {
      return "unsupported_marker";
    }
    return proseClaimFails(segment, marker, candidate);
  };

  for (const block of splitAnswerBodyIntoBlocks(body)) {
    // A table validates row by row, so several markers in one table are expected.
    if (isPipeTableBlock(block)) {
      const fail = tableBlockFails(block, byMarker, headerSources);
      if (fail) {
        return abstain(fail);
      }
      for (const marker of eligibleMarkersInBlock(block)) {
        used.add(marker);
      }
      kept.push(block);
      continue;
    }

    const markers = eligibleMarkersInBlock(block);
    if (markers.length === 0) {
      // A short lead-in ("The three areas are:") states no fact; drop it.
      if (isLeadInBlock(block)) {
        continue;
      }
      return abstain("uncited_claim");
    }
    if (markers.length === 1) {
      const marker = markers[0] ?? 0;
      const fail = validateProse(block, marker);
      if (fail) {
        return abstain(fail);
      }
      kept.push(block);
      used.add(marker);
      continue;
    }
    // A list where each item cites its own source: validate per item.
    const segments = segmentsByMarker(block);
    if (!segments) {
      return abstain("unsupported_claim");
    }
    for (const segment of segments) {
      const marker = eligibleMarkersInBlock(segment)[0] ?? 0;
      const fail = validateProse(segment, marker);
      if (fail) {
        return abstain(fail);
      }
      used.add(marker);
    }
    kept.push(block);
  }
  if (!kept.length) {
    return abstain("uncited_claim");
  }
  const citations: CitationSnapshot[] = [];
  for (const marker of [...used].sort((a, b) => a - b)) {
    const candidate = byMarker.get(marker);
    if (!candidate) {
      return abstain("unsupported_marker");
    }
    citations.push(toCitation(candidate));
  }
  return {
    status: "answered",
    markdown: kept.join("\n\n"),
    citations,
  };
}

export type ReleaseAnswerOptions = {
  headerSources?: readonly EvidenceHeaderSource[];
};

const ExtractiveAnswerSchema = z
  .object({
    passages: z
      .array(
        z
          .object({
            marker: z.number().int().min(1).max(8),
            text: z.string().trim().min(1).max(10_000),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();

/** Tolerates a model wrapping its JSON in a ```json fence. */
function stripJsonFence(reply: string): string {
  const trimmed = reply.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

export function releaseExtractiveAnswer(reply: string, candidates: readonly EvidenceCandidate[]): ReleasedAnswer {
  let data: unknown;
  try {
    data = JSON.parse(stripJsonFence(reply));
  } catch {
    return abstain("unsupported_claim");
  }
  const parsed = ExtractiveAnswerSchema.safeParse(data);
  if (!parsed.success || parsed.data.passages.length === 0) {
    return abstain("unsupported_claim");
  }
  const byMarker = new Map(candidates.map((candidate) => [candidate.marker, candidate]));
  const paragraphs: string[] = [];
  for (const { marker, text } of parsed.data.passages) {
    const candidate = byMarker.get(marker);
    const span = collapseWhitespace(stripMarkdownDecoration(text));
    if (!candidate || !boundedIncludes(collapseWhitespace(candidate.sourceExcerpt), span)) {
      return abstain("unsupported_claim");
    }
    paragraphs.push(`${span} [${marker}]`);
  }
  return releaseAnswerDraft(`STATUS: ANSWERED\n\n${paragraphs.join("\n\n")}`, candidates);
}

export function releaseAnswerDraft(
  draft: string,
  candidates: readonly EvidenceCandidate[],
  options?: ReleaseAnswerOptions,
): ReleasedAnswer {
  assertEvidenceCandidates(candidates);
  const headerSources = options?.headerSources ?? [];
  const byMarker = new Map(candidates.map((candidate) => [candidate.marker, candidate]));
  const allowed = new Set(candidates.map((candidate) => candidate.marker));
  const parsed = parseStatusDraft(draft);
  if (!parsed.status) {
    return abstain("malformed_status");
  }
  if (bodyHasUnsupportedMarker(parsed.body, allowed)) {
    return abstain("unsupported_marker");
  }
  switch (parsed.status) {
    case "abstained": {
      const hasMarker = scanBracketNumberTokens(parsed.body).length > 0;
      return {
        status: "abstained",
        markdown: STANDARD_ABSTENTION_MARKDOWN,
        citations: [],
        ...(hasMarker ? { fallbackReason: "abstained_with_markers" as const } : {}),
      };
    }
    case "conflict":
      return releaseConflict(parsed.body, byMarker, headerSources);
    case "answered":
      return releaseAnswered(parsed.body, byMarker, headerSources);
    default:
      return assertNever(parsed.status);
  }
}
