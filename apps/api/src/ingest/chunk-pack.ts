import type { ExtractionSource, SourceLocation } from "@rag/shared";
import { SourceLocationSchema } from "@rag/shared";
import { mergeLocations } from "./location-merge.js";
import type { ChunkingOptions, IngestChunk, PreparedUnit } from "./types.js";
import { estimateTokens, splitByTokenBudget } from "./tokens.js";

type ExpandedUnit = PreparedUnit & { sourceExcerpt: string };

function expandOversizedUnits(units: PreparedUnit[], maxTokens: number): ExpandedUnit[] {
  const out: ExpandedUnit[] = [];
  for (const unit of units) {
    const parts = splitByTokenBudget(unit.sourceExcerpt, maxTokens);
    if (parts.length <= 1) {
      out.push(unit);
      continue;
    }
    if (unit.omitHeaderOnSplit) {
      for (const part of parts) {
        out.push({
          sourceExcerpt: part,
          extractionSource: unit.extractionSource,
          location: unit.location,
          standaloneChunk: true,
        });
      }
      continue;
    }
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i] ?? "";
      out.push({
        sourceExcerpt: part,
        extractionSource: unit.extractionSource,
        location: unit.location,
        retrievalOnlyPrefix:
          i === 0 ? unit.retrievalOnlyPrefix : unit.continuationRetrievalOnlyPrefix,
      });
    }
  }
  return out;
}

function markdownHeadingLine(units: ExpandedUnit[]): string | null {
  const first = units[0];
  if (first?.location.kind === "markdown" && first.location.heading !== undefined) {
    return `Heading: ${first.location.heading}`;
  }
  return null;
}

function separatorBetween(prev: ExpandedUnit, curr: ExpandedUnit): string {
  const previous = prev.location;
  const next = curr.location;
  if (previous.kind === "csv" && next.kind === "csv") {
    return next.rowStart > previous.rowEnd ? "\n".repeat(next.rowStart - previous.rowEnd) : "";
  }
  if (
    (previous.kind === "text" && next.kind === "text") ||
    (previous.kind === "markdown" && next.kind === "markdown")
  ) {
    return next.lineStart > previous.lineEnd ? "\n".repeat(next.lineStart - previous.lineEnd) : "";
  }
  if (
    previous.kind === "pdf" &&
    next.kind === "pdf" &&
    previous.pageStart === next.pageStart &&
    previous.pageEnd === next.pageEnd
  ) {
    return "\n";
  }
  return "";
}

function joinSourceExcerpts(units: ExpandedUnit[]): string {
  const first = units[0];
  if (!first) {
    return "";
  }
  let excerpt = first.sourceExcerpt;
  for (let index = 1; index < units.length; index++) {
    const prev = units[index - 1];
    const curr = units[index];
    if (!prev || !curr) {
      continue;
    }
    excerpt += separatorBetween(prev, curr) + curr.sourceExcerpt;
  }
  return excerpt;
}

function derivedUnitPrefix(units: ExpandedUnit[]): string | undefined {
  const first = units[0];
  if (!first || first.retrievalOnlyPrefix === undefined) {
    return undefined;
  }
  const includesCsvHeader = units.some(
    (unit) => unit.location.kind === "csv" && unit.location.rowStart === 1,
  );
  if (includesCsvHeader && first.location.kind === "csv") {
    return undefined;
  }
  return first.retrievalOnlyPrefix;
}

function prepareUnitForNewChunk(unit: ExpandedUnit, isFirstChunk: boolean): ExpandedUnit {
  if (isFirstChunk || unit.retrievalOnlyPrefix !== undefined) {
    return unit;
  }
  if (unit.continuationRetrievalOnlyPrefix === undefined) {
    return unit;
  }
  return { ...unit, retrievalOnlyPrefix: unit.continuationRetrievalOnlyPrefix };
}

function mustSeparateFromBatch(batch: ExpandedUnit[], unit: ExpandedUnit): boolean {
  if (batch.length === 0) {
    return false;
  }
  const first = batch[0];
  if (!first) {
    return false;
  }
  if (first.extractionSource !== unit.extractionSource) {
    return true;
  }
  if (unit.standaloneChunk) {
    return true;
  }
  return false;
}

function buildRetrievalText(
  fileLine: string | null,
  units: ExpandedUnit[],
): { retrievalText: string; sourceExcerpt: string } {
  const excerpt = joinSourceExcerpts(units);
  const prefixParts: string[] = [];
  if (fileLine) {
    prefixParts.push(fileLine);
  }
  const headingLine = markdownHeadingLine(units);
  if (headingLine) {
    prefixParts.push(headingLine);
  }
  const unitPrefix = derivedUnitPrefix(units);
  if (unitPrefix) {
    prefixParts.push(unitPrefix);
  }
  if (prefixParts.length === 0) {
    return { retrievalText: excerpt, sourceExcerpt: excerpt };
  }
  const derived = prefixParts.join("\n");
  return { retrievalText: `${derived}\n\n${excerpt}`, sourceExcerpt: excerpt };
}

function finalizeChunk(
  chunkIndex: number,
  units: ExpandedUnit[],
  fileLine: string | null,
): IngestChunk {
  const extractionSource = units[0]?.extractionSource ?? "verbatim";
  let location: SourceLocation = units[0]?.location ?? { kind: "text", lineStart: 1, lineEnd: 1 };
  for (let i = 1; i < units.length; i++) {
    const u = units[i];
    if (u) {
      location = mergeLocations(location, u.location);
    }
  }
  const parsed = SourceLocationSchema.parse(location);
  const { retrievalText, sourceExcerpt } = buildRetrievalText(fileLine, units);
  return {
    chunkIndex,
    retrievalText,
    sourceExcerpt,
    extractionSource,
    highlightable: extractionSource === "verbatim",
    location: parsed,
  };
}

export function packPreparedUnits(
  units: PreparedUnit[],
  options: ChunkingOptions,
  filename: string | null,
): IngestChunk[] {
  const fileLine = filename ? `File: ${filename}` : null;
  const expanded = expandOversizedUnits(units, options.maxTokens);
  const chunks: IngestChunk[] = [];
  let batch: ExpandedUnit[] = [];
  let batchTokens = 0;

  const flush = () => {
    if (batch.length === 0) {
      return;
    }
    chunks.push(finalizeChunk(chunks.length, batch, fileLine));
    batch = [];
    batchTokens = 0;
  };

  let isFirstChunk = true;
  for (const unit of expanded) {
    if (unit.standaloneChunk) {
      flush();
      isFirstChunk = chunks.length === 0;
      batch.push(prepareUnitForNewChunk(unit, isFirstChunk));
      flush();
      isFirstChunk = false;
      continue;
    }
    const unitTokens = estimateTokens(unit.sourceExcerpt);
    if (mustSeparateFromBatch(batch, unit)) {
      flush();
      isFirstChunk = chunks.length === 0;
    }
    if (batch.length > 0 && batchTokens + unitTokens > options.targetTokens) {
      flush();
      isFirstChunk = chunks.length === 0;
    }
    batch.push(prepareUnitForNewChunk(unit, isFirstChunk));
    batchTokens += unitTokens;
    isFirstChunk = false;
  }
  flush();

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (c) {
      c.chunkIndex = i;
    }
  }
  return chunks;
}

export function singlePageChunks(
  units: PreparedUnit[],
  options: ChunkingOptions,
  filename: string | null,
): IngestChunk[] {
  return packPreparedUnits(units, options, filename);
}