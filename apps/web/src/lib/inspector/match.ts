import type { ExtractionSource, SourceLocation } from "@rag/shared";

/** Minimal structural view of a pdf.js TextItem needed for quote matching. */
export type TextLayerItem = {
  str: string;
  /** PDF transform matrix; origin is [4]/[5]. */
  transform?: readonly number[] | undefined;
  width?: number | undefined;
  height?: number | undefined;
  hasEOL?: boolean | undefined;
  dir?: string | undefined;
};

/** Per-item segment bounds in PDF user space, covering part of the unique match. */
export type QuoteBounds = {
  itemIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MatchQuoteOptions = {
  extractionSource?: ExtractionSource | undefined;
};

/** NFKC, unify newlines, collapse whitespace runs to one space, trim. Case-sensitive. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/\s+/g, " ")
    .trim();
}

function buildNormalizedStream(items: readonly TextLayerItem[]): {
  text: string;
  charItemIndex: number[];
} {
  const chars: string[] = [];
  const charItemIndex: number[] = [];

  const emitSpace = (itemIndex: number): void => {
    const last = chars[chars.length - 1];
    if (chars.length === 0 || last === " ") return;
    chars.push(" ");
    charItemIndex.push(itemIndex);
  };

  items.forEach((item, itemIndex) => {
    if (itemIndex > 0) {
      const prev = items[itemIndex - 1];
      if (prev?.hasEOL) emitSpace(itemIndex - 1);
    }
    const normalized = item.str.normalize("NFKC");
    for (const ch of normalized) {
      if (/\s/.test(ch)) {
        emitSpace(itemIndex);
        continue;
      }
      chars.push(ch);
      charItemIndex.push(itemIndex);
    }
  });

  while (chars.length > 0 && chars[chars.length - 1] === " ") {
    chars.pop();
    charItemIndex.pop();
  }
  while (chars.length > 0 && chars[0] === " ") {
    chars.shift();
    charItemIndex.shift();
  }
  return { text: chars.join(""), charItemIndex };
}

/** The text item's own PDF box. Never a character-fraction of that box. */
function fullItemBounds(item: TextLayerItem, itemIndex: number): QuoteBounds | null {
  const transform = item.transform;
  const width = item.width;
  const height = item.height;
  if (
    !transform ||
    transform.length < 6 ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const originX = transform[4];
  const originY = transform[5];
  if (typeof originX !== "number" || typeof originY !== "number") return null;
  const rtl = item.dir === "rtl";
  return {
    itemIndex,
    x: rtl ? originX - width : originX,
    y: originY - height,
    width,
    height,
  };
}

/**
 * Bounds of the single reliable normalized match, or [] when there is no
 * unique match, a covered item has no geometry, or the source is not verbatim.
 * A box is the text item's own transform bounds, and only when every
 * non-space character of that item sits inside the match. Partial items are
 * omitted rather than sliced by character fraction.
 */
export function matchQuoteInTextLayer(
  quote: string,
  items: readonly TextLayerItem[],
  options?: MatchQuoteOptions,
): QuoteBounds[] {
  if (options?.extractionSource === "vision_extracted") return [];
  const needle = normalizeForMatch(quote);
  if (!needle) return [];

  const stream = buildNormalizedStream(items);
  const occurrences: number[] = [];
  let from = 0;
  for (;;) {
    const found = stream.text.indexOf(needle, from);
    if (found === -1) break;
    occurrences.push(found);
    from = found + 1;
    if (occurrences.length > 1) return [];
  }
  if (occurrences.length !== 1) return [];
  const start = occurrences[0];
  if (start === undefined) return [];
  const end = start + needle.length;

  const nonSpaceTotal = new Map<number, number>();
  const nonSpaceCovered = new Map<number, number>();
  for (let i = 0; i < stream.text.length; i += 1) {
    if (stream.text[i] === " ") continue;
    const itemIndex = stream.charItemIndex[i];
    if (itemIndex === undefined) return [];
    nonSpaceTotal.set(itemIndex, (nonSpaceTotal.get(itemIndex) ?? 0) + 1);
    if (i >= start && i < end) {
      nonSpaceCovered.set(itemIndex, (nonSpaceCovered.get(itemIndex) ?? 0) + 1);
    }
  }

  const bounds: QuoteBounds[] = [];
  for (const itemIndex of [...nonSpaceCovered.keys()].sort((a, b) => a - b)) {
    const total = nonSpaceTotal.get(itemIndex) ?? 0;
    const coveredCount = nonSpaceCovered.get(itemIndex) ?? 0;
    if (total === 0 || coveredCount !== total) continue;
    const item = items[itemIndex];
    if (!item) return [];
    const seg = fullItemBounds(item, itemIndex);
    if (!seg) return [];
    bounds.push(seg);
  }
  return bounds;
}

/** Highlight bounds for a citation: PDF + verbatim only, unique match only. */
export function getCitationHighlightBounds(
  citation: {
    location: SourceLocation;
    extractionSource: ExtractionSource;
    verbatimQuote?: string | undefined;
  },
  items: readonly TextLayerItem[],
): QuoteBounds[] {
  if (citation.location.kind !== "pdf") return [];
  if (citation.extractionSource !== "verbatim") return [];
  if (!("verbatimQuote" in citation) || typeof citation.verbatimQuote !== "string") return [];
  return matchQuoteInTextLayer(citation.verbatimQuote, items, {
    extractionSource: citation.extractionSource,
  });
}
