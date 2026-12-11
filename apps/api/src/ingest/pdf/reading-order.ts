export type TextItemLike = {
  str: string;
  transform: number[];
};

export type TextLine = {
  y: number;
  items: { x: number; text: string }[];
};

const Y_TOLERANCE = 2;

export function clusterTextLines(items: TextItemLike[]): TextLine[] {
  const withPos = items
    .map((item) => ({
      x: item.transform[4] ?? 0,
      y: item.transform[5] ?? 0,
      text: item.str,
    }))
    .filter((t) => t.text.length > 0);

  const lines: TextLine[] = [];
  for (const item of withPos) {
    let line = lines.find((l) => Math.abs(l.y - item.y) <= Y_TOLERANCE);
    if (!line) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }
    line.items.push({ x: item.x, text: item.text });
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
  }
  lines.sort((a, b) => b.y - a.y);
  return lines;
}

export function linesToPageText(lines: TextLine[]): string {
  return lines
    .map((line) => line.items.map((i) => i.text).join(" "))
    .join("\n");
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length;
}

export function lineCellPositions(line: TextLine): number[] {
  if (line.items.length <= 1) {
    return line.items.map((i) => i.x);
  }
  const gaps: number[] = [];
  for (let i = 1; i < line.items.length; i++) {
    const prev = line.items[i - 1];
    const curr = line.items[i];
    if (prev && curr) {
      gaps.push(curr.x - prev.x);
    }
  }
  gaps.sort((a, b) => a - b);
  const normalWordGap = gaps[0] ?? 1;
  const breakGap = Math.max(normalWordGap * 1.75, normalWordGap + 4);

  const positions = [line.items[0]?.x ?? 0];
  for (let i = 1; i < line.items.length; i++) {
    const prev = line.items[i - 1];
    const curr = line.items[i];
    if (prev && curr && curr.x - prev.x >= breakGap) {
      positions.push(curr.x);
    }
  }
  return positions;
}