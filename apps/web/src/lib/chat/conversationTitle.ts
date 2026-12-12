import {
  CONVERSATION_TITLE_MAX_LENGTH,
  type ConversationMutationResponse,
} from "@rag/shared";

/** Short sidebar titles stay concise while respecting the shared schema max. */
export const AUTO_CONVERSATION_TITLE_LIMIT = 40;

const NEW_CHAT_TITLE = "New chat";
const MIN_WORD_BOUNDARY_INDEX = 10;

/**
 * Collapse whitespace and shorten to the start of the first question (<= 40 chars)
 * on a clean word boundary with an ellipsis when truncated.
 */
export function conversationTitleFromQuestion(question: string): string {
  const collapsed = question.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return NEW_CHAT_TITLE;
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
  return stem.length > 0 ? `${stem}…` : NEW_CHAT_TITLE;
}

/** Create the first conversation with a short title taken from the question. */
export function createTitledConversation(
  question: string,
  create: (title: string) => Promise<ConversationMutationResponse>,
): Promise<ConversationMutationResponse> {
  return create(conversationTitleFromQuestion(question));
}
