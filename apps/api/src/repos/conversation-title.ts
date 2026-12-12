import { CONVERSATION_TITLE_MAX_LENGTH } from "@rag/shared";

export const AUTO_CONVERSATION_TITLE_LIMIT = 40;

const DEFAULT_TITLE = "New chat";
const MIN_WORD_BOUNDARY_INDEX = 10;

export function isDefaultConversationTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed.length === 0 || trimmed === DEFAULT_TITLE;
}

export function shortConversationTitleFromQuestion(question: string): string {
  const collapsed = question.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return DEFAULT_TITLE;
  }
  const limit = Math.min(AUTO_CONVERSATION_TITLE_LIMIT, CONVERSATION_TITLE_MAX_LENGTH);
  const characters = Array.from(collapsed);
  if (characters.length <= limit) {
    return collapsed;
  }
  const budget = Math.max(1, limit - 1);
  const previous = characters[budget - 1];
  const next = characters[budget];
  const atBoundary = next === undefined || next === " " || previous === " ";
  let end = budget;
  if (!atBoundary) {
    const lastSpace = characters.slice(0, budget).join("").lastIndexOf(" ");
    if (lastSpace >= MIN_WORD_BOUNDARY_INDEX) {
      end = lastSpace;
    }
  }
  const stem = characters
    .slice(0, end)
    .join("")
    .trim()
    .replace(/[,;:\-–—]+$/u, "")
    .trim();
  return stem.length > 0 ? `${stem}…` : DEFAULT_TITLE;
}
