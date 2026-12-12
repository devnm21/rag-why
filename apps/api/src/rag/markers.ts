export function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * Removes presentational Markdown a model wraps around an otherwise verbatim
 * quote: ATX headings, blockquote markers, list bullets, numbered-list
 * prefixes, and paired emphasis markers. Only decoration is removed, so the
 * words that remain still have to occur in the source excerpt.
 */
export function stripMarkdownDecoration(text: string): string {
  return text
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?)/gm, "")
    .replace(/^[ \t]*(?:[-*+][ \t]+|\d{1,3}[.)][ \t]+)/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[\s(])__([^_]+)__(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, "$1$2");
}

/** True when needle occurs without cutting an alphanumeric token. Empty needles never match. */
export function boundedIncludes(haystack: string, needle: string): boolean {
  if (needle.length === 0) {
    return false;
  }
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) {
      return false;
    }
    const before = at > 0 ? haystack[at - 1] ?? "" : "";
    const after = haystack[at + needle.length] ?? "";
    const edge = (ch: string) => ch.length === 0 || !/[A-Za-z0-9]/.test(ch);
    if (edge(before) && edge(after)) {
      return true;
    }
    from = at + 1;
  }
  return false;
}
export function scanBracketNumberTokens(
  text: string,
): Array<{ marker: number; inRange1to8: boolean }> {
  const tokens: Array<{ marker: number; inRange1to8: boolean }> = [];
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
        tokens.push({
          marker: parsed.marker,
          inRange1to8: parsed.marker >= 1 && parsed.marker <= 8,
        });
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
  return tokens;
}

function parseBracketNumber(text: string, start: number): { marker: number; end: number } | null {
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

/** Skip `[label]`, and the `(url)` when this bracket starts a link or image. */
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

export function bodyHasUnsupportedMarker(body: string, allowedMarkers: ReadonlySet<number>): boolean {
  return scanBracketNumberTokens(body).some((t) => !t.inRange1to8 || !allowedMarkers.has(t.marker));
}

export function eligibleMarkersInBlock(block: string): number[] {
  return scanBracketNumberTokens(block)
    .filter((t) => t.inRange1to8)
    .map((t) => t.marker);
}
