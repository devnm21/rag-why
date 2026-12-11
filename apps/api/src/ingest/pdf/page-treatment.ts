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