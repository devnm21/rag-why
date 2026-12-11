import {
  clusterTextLines,
  countWords,
  lineCellPositions,
  linesToPageText,
  type TextItemLike,
} from "./reading-order.js";

export type PageTreatment =
  | { kind: "prose"; text: string }
  | { kind: "sparse_image" }
  | { kind: "table_structure" };

export function detectPageTreatment(
  textItems: TextItemLike[],
  hasImageOp: boolean,
): PageTreatment {
  const lines = clusterTextLines(textItems);
  const text = linesToPageText(lines);
  const hasImage = hasImageOp;
  const words = countWords(text);

  if (hasImage && words < 20) {
    return { kind: "sparse_image" };
  }

  if (detectNativeTableStructure(lines)) {
    return { kind: "table_structure" };
  }

  return { kind: "prose", text };
}

function detectNativeTableStructure(
  lines: ReturnType<typeof clusterTextLines>,
): boolean {
  const multiCellLines = lines
    .map((line) => ({
      line,
      positions: lineCellPositions(line),
      cells: line.items.length >= 2 ? lineCellPositions(line).length + 1 : 0,
    }))
    .filter((l) => l.line.items.length >= 2);

  if (multiCellLines.length < 3) {
    return false;
  }

  const positionSets = multiCellLines.map((l) => l.positions);
  let alignedPairs = 0;
  for (let i = 0; i < positionSets.length; i++) {
    for (let j = i + 1; j < positionSets.length; j++) {
      const a = positionSets[i];
      const b = positionSets[j];
      if (a && b && positionsAlign(a, b)) {
        alignedPairs++;
      }
    }
  }
  return alignedPairs >= 2;
}

function positionsAlign(a: number[], b: number[]): boolean {
  let matches = 0;
  for (const x of a) {
    if (b.some((y) => Math.abs(x - y) <= 3)) {
      matches++;
    }
  }
  return matches >= 2;
}

export type TablePageSegments = {
  leadingProse: string[];
  trailingProse: string[];
};

/** Prose lines outside the native grid y-span; grid lines are omitted. */
export function segmentsOutsideNativeTable(
  lines: ReturnType<typeof clusterTextLines>,
): TablePageSegments | null {
  if (!detectNativeTableStructure(lines)) {
    return null;
  }

  const multiCell: { index: number; positions: number[] }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line) {
      continue;
    }
    if (line.items.length >= 2) {
      multiCell.push({ index, positions: lineCellPositions(line) });
    }
  }

  const gridLineIndices = new Set<number>();
  for (let i = 0; i < multiCell.length; i++) {
    const a = multiCell[i];
    if (!a) {
      continue;
    }
    for (let j = i + 1; j < multiCell.length; j++) {
      const b = multiCell[j];
      if (b && positionsAlign(a.positions, b.positions)) {
        gridLineIndices.add(a.index);
        gridLineIndices.add(b.index);
      }
    }
  }

  if (gridLineIndices.size === 0) {
    return null;
  }

  let gridTopY = -Infinity;
  let gridBottomY = Infinity;
  for (const index of gridLineIndices) {
    const line = lines[index];
    if (!line) {
      continue;
    }
    gridTopY = Math.max(gridTopY, line.y);
    gridBottomY = Math.min(gridBottomY, line.y);
  }

  const leadingProse: string[] = [];
  const trailingProse: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (gridLineIndices.has(index)) {
      continue;
    }
    const line = lines[index];
    if (!line) {
      continue;
    }
    const text = line.items.map((item) => item.text).join(" ");
    if (text.trim().length === 0) {
      continue;
    }
    if (line.y > gridTopY) {
      leadingProse.push(text);
    } else if (line.y < gridBottomY) {
      trailingProse.push(text);
    }
  }

  return { leadingProse, trailingProse };
}