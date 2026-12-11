export function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

/** Split text so every part is <= maxTokens; concatenation restores `text`. */
export function splitByTokenBudget(text: string, maxTokens: number): string[] {
  if (text.length === 0) {
    return [];
  }
  if (estimateTokens(text) <= maxTokens) {
    return [text];
  }

  const parts: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (estimateTokens(remaining) <= maxTokens) {
      parts.push(remaining);
      break;
    }
    const splitAt = findSplitIndex(remaining, maxTokens);
    if (splitAt <= 0) {
      parts.push(remaining.slice(0, 1));
      remaining = remaining.slice(1);
      continue;
    }
    parts.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  return parts;
}

function findSplitIndex(text: string, maxTokens: number): number {
  const byWhitespace = splitAtLastFittingWord(text, maxTokens);
  if (byWhitespace > 0) {
    return byWhitespace;
  }
  return splitByCharacters(text, maxTokens);
}

function splitAtLastFittingWord(text: string, maxTokens: number): number {
  let lastGood = 0;
  let built = "";
  const parts = text.match(/\S+|\s+/g) ?? [];
  for (const piece of parts) {
    const candidate = built + piece;
    if (estimateTokens(candidate) <= maxTokens) {
      built = candidate;
      if (piece.trim().length > 0) {
        lastGood = built.length;
      }
    } else if (piece.trim().length > 0) {
      break;
    } else {
      break;
    }
  }
  return lastGood;
}

function splitByCharacters(text: string, maxTokens: number): number {
  for (let i = 1; i <= text.length; i++) {
    if (estimateTokens(text.slice(0, i)) > maxTokens) {
      return Math.max(1, i - 1);
    }
  }
  return text.length;
}