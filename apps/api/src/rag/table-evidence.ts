import type { SourceLocation } from "@rag/shared";
import { decodeCsvFields, parseCsvRecords } from "../ingest/formats/csv-parse.js";
import type { EvidenceCandidate } from "./evidence-gate.js";

export type TableRow = string[];

export type ParsedTable = {
  headers: string[];
  rows: TableRow[];
};

export type EvidenceHeaderSource = {
  documentId: string;
  versionId: string;
  location: SourceLocation;
  sourceExcerpt: string;
};

const PIPE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function splitPipeCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isPipeDelimiterRow(line: string): boolean {
  return PIPE_DELIMITER.test(line.trim());
}

function uniformColumnCount(lines: string[]): number | null {
  const counts = lines.map((line) => splitPipeCells(line).length);
  const first = counts[0];
  if (first === undefined || first === 0) {
    return null;
  }
  return counts.every((count) => count === first) ? first : null;
}

export function parsePipeTable(block: string): ParsedTable | null {
  const lines = block.split("\n").filter((line) => line.trim());
  if (lines.length < 2) {
    return null;
  }
  const headerLine = lines[0] ?? "";
  const delimiterLine = lines[1] ?? "";
  if (!headerLine.includes("|") || !isPipeDelimiterRow(delimiterLine)) {
    return null;
  }
  const headerCells = splitPipeCells(headerLine);
  const delimiterCells = splitPipeCells(delimiterLine);
  if (headerCells.length !== delimiterCells.length || headerCells.length === 0) {
    return null;
  }
  for (const cell of delimiterCells) {
    const compact = cell.replace(/\s/g, "");
    if (!/^:?-{3,}:?$/.test(compact)) {
      return null;
    }
  }
  const bodyLines = lines.slice(2);
  const columns = headerCells.length;
  for (const bodyLine of bodyLines) {
    if (splitPipeCells(bodyLine).length !== columns) {
      return null;
    }
  }
  return {
    headers: headerCells,
    rows: bodyLines.map((line) => splitPipeCells(line)),
  };
}

function logicalCsvRows(excerpt: string): string[][] {
  return parseCsvRecords(excerpt.trim())
    .map((record) => record.raw.trim())
    .filter((raw) => raw.length > 0)
    .map((raw) => decodeCsvFields(raw));
}

function csvHeaderFromExcerpt(candidate: EvidenceCandidate): string[] | null {
  if (candidate.location.kind !== "csv" || candidate.location.rowStart !== 1) {
    return null;
  }
  const header = logicalCsvRows(candidate.sourceExcerpt)[0];
  return header && header.length > 0 ? header : null;
}

export function authenticCsvHeader(excerpt: string, location: SourceLocation): string[] | null {
  if (location.kind !== "csv" || location.rowStart !== 1) {
    return null;
  }
  const header = logicalCsvRows(excerpt)[0];
  return header && header.length > 0 ? header : null;
}

export function authenticPipeHeader(excerpt: string): string[] | null {
  const table = parsePipeTable(excerpt);
  return table?.headers ?? null;
}

function stripColumnsPrefix(text: string): string | null {
  const match = /^Columns:\s*(.+)$/m.exec(text);
  if (!match) {
    return null;
  }
  return match[1]?.trim() ?? null;
}

function headersMatch(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((cell, index) => cell.trim() === (b[index] ?? "").trim());
}

function peerHeaders(
  candidate: EvidenceCandidate,
  headerSources: readonly EvidenceHeaderSource[],
): string[][] {
  const peers: string[][] = [];
  for (const source of headerSources) {
    if (source.documentId !== candidate.documentId || source.versionId !== candidate.versionId) {
      continue;
    }
    const csv = authenticCsvHeader(source.sourceExcerpt, source.location);
    if (csv) {
      peers.push(csv);
      continue;
    }
    const pipe = authenticPipeHeader(source.sourceExcerpt);
    if (pipe) {
      peers.push(pipe);
    }
  }
  return peers;
}

function validateRetrievalHeaderEcho(
  candidate: EvidenceCandidate,
  headers: readonly string[],
): boolean {
  const lines = candidate.retrievalText.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const columnsRaw = stripColumnsPrefix(line);
    if (columnsRaw !== null) {
      if (!headersMatch(decodeCsvFields(columnsRaw), headers)) {
        return false;
      }
    }
    if (line.includes("|") && isPipeDelimiterRow(lines[index + 1] ?? "")) {
      const headerCells = splitPipeCells(line);
      if (headerCells.length === headers.length) {
        if (!headersMatch(headerCells, headers)) {
          return false;
        }
      }
    }
  }
  return true;
}

function resolveContinuationHeaders(
  candidate: EvidenceCandidate,
  bodyColumns: number,
  headerSources: readonly EvidenceHeaderSource[],
): string[] | null {
  const matching = peerHeaders(candidate, headerSources).filter((h) => h.length === bodyColumns);
  if (matching.length === 0) {
    return null;
  }
  const first = matching[0];
  if (!first) {
    return null;
  }
  for (const headers of matching) {
    if (!headersMatch(headers, first)) {
      return null;
    }
  }
  if (!validateRetrievalHeaderEcho(candidate, first)) {
    return null;
  }
  return first;
}

export function parseCsvBodyRows(candidate: EvidenceCandidate): TableRow[] {
  const rows = logicalCsvRows(candidate.sourceExcerpt);
  if (candidate.location.kind === "csv" && candidate.location.rowStart === 1) {
    return rows.slice(1);
  }
  return rows;
}

export function resolveSourceTable(
  candidate: EvidenceCandidate,
  headerSources: readonly EvidenceHeaderSource[] = [],
): ParsedTable | null {
  const localCsvHeader = csvHeaderFromExcerpt(candidate);
  if (localCsvHeader) {
    return {
      headers: localCsvHeader,
      rows: parseCsvBodyRows(candidate),
    };
  }

  const pipe = parsePipeTable(candidate.sourceExcerpt);
  if (pipe) {
    return pipe;
  }

  if (candidate.location.kind === "csv") {
    const rows = parseCsvBodyRows(candidate);
    if (rows.length === 0) {
      return null;
    }
    const bodyCols = rows[0]?.length ?? 0;
    const headers = resolveContinuationHeaders(candidate, bodyCols, headerSources);
    if (!headers) {
      return null;
    }
    return { headers, rows };
  }

  if (candidate.sourceExcerpt.includes("|")) {
    const rows = candidate.sourceExcerpt
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => splitPipeCells(line));
    if (rows.length === 0) {
      return null;
    }
    const bodyCols = rows[0]?.length ?? 0;
    const headers = resolveContinuationHeaders(candidate, bodyCols, headerSources);
    if (!headers) {
      return null;
    }
    if (!uniformColumnCount(candidate.sourceExcerpt.split("\n").filter((l) => l.trim()))) {
      return null;
    }
    return { headers, rows };
  }

  return null;
}