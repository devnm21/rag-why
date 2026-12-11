/**
 * Web mirror of `apps/api/src/rag/markers.ts` eligibility scanning.
 * A bracket-number token is eligible only when it is not inside a fenced
 * code block, inline code, an escaped bracket pair, an image, a
 * reference-style line, or a complete link label/destination.
 * Do not import `apps/api` from `apps/web`.
 */
export type EligibleMarkerSpan = {
  marker: number;
  start: number;
  end: number;
};

export function eligibleMarkerSpans(text: string): EligibleMarkerSpan[] {
  const spans: EligibleMarkerSpan[] = [];
  let i = 0;
  let inFence = false;
  let fenceMarker = "";
  let inInlineCode = false;
  while (i < text.length) {
    if (inFence) {
      if (text.startsWith(fenceMarker, i) && (i === 0 || text[i - 1] === "\n")) {
        i += fenceMarker.length;
        inFence = false;
        continue;
      }
      i += 1;
      continue;
    }
    if (inInlineCode) {
      if (text[i] === "`") {
        inInlineCode = false;
      }
      i += 1;
      continue;
    }
    if (text[i] === "\\" && i + 1 < text.length && (text[i + 1] === "[" || text[i + 1] === "]")) {
      i += 2;
      continue;
    }
    if (text.startsWith("```", i) || text.startsWith("~~~", i)) {
      fenceMarker = text.startsWith("```", i) ? "```" : "~~~";
      i += 3;
      inFence = true;
      continue;
    }
    if (text[i] === "`") {
      inInlineCode = true;
      i += 1;
      continue;
    }
    if (text[i] === "!" && text[i + 1] === "[") {
      i = skipLinkOrLabel(text, i + 1);
      continue;
    }
    if (text[i] === "[") {
      if (atLineStart(text, i) && isReferencePrefix(text, i)) {
        i = skipReferenceLine(text, i);
        continue;
      }
      const parsed = parseBracketNumber(text, i);
      if (parsed) {
        if (text[parsed.end] === "(") {
          i = skipParen(text, parsed.end + 1);
          continue;
        }
        if (parsed.marker >= 1 && parsed.marker <= 8) {
          spans.push({ marker: parsed.marker, start: i, end: parsed.end });
        }
        i = parsed.end;
        continue;
      }
      const afterLabel = skipBracketLabel(text, i + 1);
      if (text[afterLabel] === "(") {
        i = skipParen(text, afterLabel + 1);
        continue;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return spans;
}

function parseBracketNumber(
  text: string,
  start: number,
): { marker: number; end: number } | null {
  if (text[start] !== "[") {
    return null;
  }
  let j = start + 1;
  const first = text[j];
  if (first === undefined || first < "0" || first > "9") {
    return null;
  }
  let digits = "";
  while (j < text.length) {
    const digit = text[j];
    if (digit === undefined || digit < "0" || digit > "9") {
      break;
    }
    digits += digit;
    j += 1;
  }
  if (j >= text.length || text[j] !== "]") {
    return null;
  }
  const marker = Number(digits);
  if (!Number.isInteger(marker) || String(marker) !== digits) {
    return { marker: 99, end: j + 1 };
  }
  return { marker, end: j + 1 };
}

function atLineStart(text: string, index: number): boolean {
  return index === 0 || text[index - 1] === "\n";
}

function skipLinkOrLabel(text: string, bracketStart: number): number {
  const afterLabel = skipBracketLabel(text, bracketStart + 1);
  if (text[afterLabel] === "(") {
    return skipParen(text, afterLabel + 1);
  }
  return Math.max(afterLabel, bracketStart + 1);
}

function skipBracketLabel(text: string, labelStart: number): number {
  let depth = 1;
  let i = labelStart;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
    } else if (ch === "[") {
      depth += 1;
      i += 1;
    } else if (ch === "]") {
      depth -= 1;
      i += 1;
      if (depth === 0) {
        return i;
      }
    } else {
      i += 1;
    }
  }
  return i;
}

function skipParen(text: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < text.length && depth > 0) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;
    }
    i += 1;
  }
  return i;
}

function isReferencePrefix(text: string, bracketStart: number): boolean {
  const parsed = parseBracketNumber(text, bracketStart);
  if (!parsed) {
    return false;
  }
  let i = parsed.end;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) {
    i += 1;
  }
  return i < text.length && text[i] === ":";
}

function skipReferenceLine(text: string, bracketStart: number): number {
  const parsed = parseBracketNumber(text, bracketStart);
  if (!parsed) {
    return bracketStart + 1;
  }
  let i = parsed.end;
  while (i < text.length && text[i] !== "\n") {
    i += 1;
  }
  return i;
}
