import { ExtractionFailedError } from "../errors.js";
import type { PreparedUnit } from "../types.js";

const UNKNOWN_CELL = "unknown";
const UNKNOWN_TOKENS = new Set(["?", "[unreadable]", "[unknown]", "unknown"]);

export type ParsedTable = {
  localHeaderCells: readonly string[] | null;
  /** Full table for embedding context when the page supplies its own header. */
  markdown: string;
  /** Citation evidence only; excludes inherited headers from a prior page. */
  sourceExcerpt: string;
  headerBlock: string | null;
  /** Header + separator from inherited cells only; retrievalText, not sourceExcerpt. */
  inheritedRetrievalHeaderBlock: string | null;
  bodyRowLines: readonly string[];
};

function normalizeCell(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || UNKNOWN_TOKENS.has(trimmed.toLowerCase())) {
    return UNKNOWN_CELL;
  }
  return trimmed;
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((c) => normalizeCell(c));
}

function isSeparatorRow(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed);
}

export function parseVisionMarkdownTable(
  markdown: string,
  inheritedHeaderCells: readonly string[] | null,
  pageNumber: number,
  inheritedHeaderSeenOnPage: boolean,
): ParsedTable {
  const trimmed = markdown.trim();
  const fenced = /^(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i.exec(trimmed);
  const table = (fenced?.[2] ?? trimmed).trim();
  const lines = table ? table.split(/\r?\n/).map((line) => line.trimEnd()) : [];

  if (lines.length === 0) {
    throw new ExtractionFailedError(
      "invalid_vision_output",
      true,
      pageNumber,
      "Vision table output was empty",
    );
  }

  let headerCells: string[] | null = null;
  let separatorLine: string | null = null;
  let bodyStart = 0;

  if (lines.length >= 2 && isSeparatorRow(lines[1] ?? "")) {
    const modelHeader = parseTableRow(lines[0] ?? "");
    const copiedHeader = inheritedHeaderCells !== null && !inheritedHeaderSeenOnPage &&
      inheritedHeaderCells.length === modelHeader.length &&
      modelHeader.every((cell, index) => cell.toLowerCase() === inheritedHeaderCells[index]?.toLowerCase());
    headerCells = copiedHeader ? [...inheritedHeaderCells] : modelHeader;
    separatorLine = copiedHeader ? null : (lines[1] ?? "");
    bodyStart = 2;
  } else if (inheritedHeaderCells !== null) {
    headerCells = [...inheritedHeaderCells];
    bodyStart = 0;
    const firstRow = parseTableRow(lines[0] ?? "");
    if (firstRow.length !== headerCells.length) {
      throw new ExtractionFailedError(
        "invalid_vision_output",
        true,
        pageNumber,
        "Body row column count does not match inherited header",
      );
    }
  } else {
    throw new ExtractionFailedError(
      "invalid_vision_output",
      true,
      pageNumber,
      "Vision table missing header and separator",
    );
  }

  const bodyLines: string[] = [];
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (isSeparatorRow(line)) {
      throw new ExtractionFailedError(
        "invalid_vision_output",
        true,
        pageNumber,
        "Unexpected separator row in vision table body",
      );
    }
    const cells = parseTableRow(line);
    if (cells.length !== headerCells.length) {
      throw new ExtractionFailedError(
        "invalid_vision_output",
        true,
        pageNumber,
        "Inconsistent column count in vision table",
      );
    }
    bodyLines.push(`| ${cells.join(" | ")} |`);
  }

  const headerBlock =
    separatorLine !== null ? `${lines[0]}\n${separatorLine}` : null;

  const headerLine = `| ${headerCells.join(" | ")} |`;
  const sepLine = separatorLine ?? `| ${headerCells.map(() => "---").join(" | ")} |`;
  const fullMarkdown = [headerLine, sepLine, ...bodyLines].join("\n");
  const bodyOnly = bodyLines.join("\n");
  const usedInheritedOnly = headerBlock === null && inheritedHeaderCells !== null;
  const sourceExcerpt = usedInheritedOnly ? bodyOnly : fullMarkdown;
  const inheritedRetrievalHeaderBlock = usedInheritedOnly
    ? `${headerLine}\n${sepLine}`
    : null;

  return {
    localHeaderCells: headerBlock !== null ? headerCells : null,
    markdown: fullMarkdown,
    sourceExcerpt,
    headerBlock,
    inheritedRetrievalHeaderBlock,
    bodyRowLines: bodyLines,
  };
}

export function parsedTableToRowUnits(parsed: ParsedTable, pageNumber: number): PreparedUnit[] {
  const location = { kind: "pdf" as const, pageStart: pageNumber, pageEnd: pageNumber };
  const units: PreparedUnit[] = [];
  const continuationPrefix =
    parsed.headerBlock ?? parsed.inheritedRetrievalHeaderBlock ?? undefined;

  if (parsed.headerBlock) {
    units.push({
      sourceExcerpt: parsed.headerBlock,
      extractionSource: "vision_extracted",
      location,
    });
  }

  let isFirstBodyRow = true;
  for (const rowLine of parsed.bodyRowLines) {
    units.push({
      sourceExcerpt: rowLine,
      extractionSource: "vision_extracted",
      location,
      retrievalOnlyPrefix:
        isFirstBodyRow && parsed.inheritedRetrievalHeaderBlock
          ? parsed.inheritedRetrievalHeaderBlock
          : undefined,
      continuationRetrievalOnlyPrefix: continuationPrefix,
      omitHeaderOnSplit: true,
    });
    isFirstBodyRow = false;
  }

  return units;
}
