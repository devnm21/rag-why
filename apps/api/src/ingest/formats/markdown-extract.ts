import type { PreparedUnit } from "../types.js";
import { createFenceState, isEscapedAt, updateFenceState } from "./markdown-fence.js";

function parseHeading(line: string): { level: number; title: string } | null {
  let i = 0;
  while (i < line.length && line[i] === "#") {
    if (isEscapedAt(line, i)) {
      return null;
    }
    i++;
  }
  if (i === 0 || line[i] !== " ") {
    return null;
  }
  const level = i;
  const title = line.slice(i + 1).trim();
  if (title.length === 0) {
    return null;
  }
  return { level, title };
}

function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) {
    return false;
  }
  let pipes = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "|" && !isEscapedAt(line, i)) {
      pipes++;
    }
  }
  return pipes >= 2;
}

function tableHeaderSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed);
}

export function extractMarkdownUnits(source: string): PreparedUnit[] {
  if (source.length === 0) {
    return [];
  }
  const lines = source.split("\n");
  const units: PreparedUnit[] = [];
  const headingStack: { level: number; title: string }[] = [];
  let fence = createFenceState();
  let paraStart = 0;
  let paraLines: string[] = [];
  let firstHeadingLineNo: number | null = null;

  const headingPath = (): string | undefined => {
    if (headingStack.length === 0) {
      return undefined;
    }
    return headingStack.map((h) => h.title).join(" > ");
  };

  const pushUnit = (lineStart: number, lineEnd: number, excerpt: string, tableHeaderBlock?: string) => {
    if (excerpt.trim().length === 0) {
      return;
    }
    const loc: PreparedUnit["location"] = {
      kind: "markdown",
      lineStart,
      lineEnd,
    };
    const path = headingPath();
    if (path !== undefined && firstHeadingLineNo !== null && lineStart >= firstHeadingLineNo) {
      loc.heading = path;
    }
    units.push({
      sourceExcerpt: excerpt,
      extractionSource: "verbatim",
      location: loc,
      continuationRetrievalOnlyPrefix: tableHeaderBlock,
    });
  };

  const flushParagraph = (lineEnd: number) => {
    if (paraLines.length === 0) {
      return;
    }
    pushUnit(paraStart, lineEnd, paraLines.join("\n"));
    paraLines = [];
  };

  fence = createFenceState();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const lineNo = i + 1;
    fence = updateFenceState(fence, line);

    if (fence.inFence) {
      if (paraLines.length === 0) {
        paraStart = lineNo;
      }
      paraLines.push(line);
      i++;
      continue;
    }

    const heading = parseHeading(line);
    if (heading) {
      flushParagraph(lineNo - 1);
      if (firstHeadingLineNo === null) {
        firstHeadingLineNo = lineNo;
      }
      while (headingStack.length > 0) {
        const top = headingStack[headingStack.length - 1];
        if (top && top.level >= heading.level) {
          headingStack.pop();
        } else {
          break;
        }
      }
      headingStack.push(heading);
      pushUnit(lineNo, lineNo, line);
      i++;
      continue;
    }

    if (isTableRow(line)) {
      flushParagraph(lineNo - 1);
      const tableStart = lineNo;
      const tableLines: string[] = [];
      let headerBlock: string | null = null;
      while (i < lines.length) {
        const tline = lines[i] ?? "";
        const innerFence = updateFenceState(fence, tline);
        if (innerFence.inFence) {
          break;
        }
        if (!isTableRow(tline)) {
          break;
        }
        tableLines.push(tline);
        if (tableLines.length === 2 && tableHeaderSeparator(tableLines[1] ?? "")) {
          headerBlock = `${tableLines[0]}\n${tableLines[1]}`;
        }
        i++;
      }
      const excerpt = tableLines.join("\n");
      pushUnit(tableStart, lineNo + tableLines.length - 1, excerpt, headerBlock ?? undefined);
      continue;
    }

    if (line.trim().length === 0) {
      flushParagraph(lineNo - 1 > 0 ? lineNo - 1 : lineNo);
      paraStart = lineNo + 1;
      i++;
      continue;
    }

    if (paraLines.length === 0) {
      paraStart = lineNo;
    }
    paraLines.push(line);
    i++;
  }
  flushParagraph(lines.length);
  return units;
}