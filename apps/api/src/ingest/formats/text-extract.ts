import type { PreparedUnit } from "../types.js";

export function extractTextUnits(source: string): PreparedUnit[] {
  if (source.length === 0) {
    return [];
  }
  const lines = source.split("\n");
  const units: PreparedUnit[] = [];
  let blockStart = 1;
  let blockLines: string[] = [];

  const flushBlock = (lineEnd: number) => {
    if (blockLines.length === 0) {
      return;
    }
    const excerpt = blockLines.join("\n");
    if (excerpt.trim().length === 0) {
      blockLines = [];
      blockStart = lineEnd + 1;
      return;
    }
    units.push({
      sourceExcerpt: excerpt,
      extractionSource: "verbatim",
      location: { kind: "text", lineStart: blockStart, lineEnd },
    });
    blockLines = [];
    blockStart = lineEnd + 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const lineNo = i + 1;
    if (line.trim().length === 0) {
      flushBlock(lineNo - 1 > 0 ? lineNo - 1 : lineNo);
      if (blockLines.length === 0) {
        blockStart = lineNo + 1;
      }
      continue;
    }
    if (blockLines.length === 0) {
      blockStart = lineNo;
    }
    blockLines.push(line);
  }
  if (blockLines.length > 0) {
    flushBlock(lines.length);
  }
  return units;
}