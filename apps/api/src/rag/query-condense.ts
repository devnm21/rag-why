const EARLIER_QUESTION_MAX = 500;
const MAX_PRIOR_QUESTIONS = 4;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const QUOTED_RE = /"[^"]{1,200}"/g;
const NUMBER_TOKEN_RE = /\b\d+(?:\.\d+)?\b/g;

function tokensWithDigit(text: string): string[] {
  const out = new Set<string>();
  for (const part of text.split(/\s+/)) {
  const trimmed = part.replace(/^[^\w]+|[^\w]+$/g, "");
    if (trimmed.length >= 4 && /\d/.test(trimmed)) {
      out.add(trimmed.toLowerCase());
    }
  }
  return [...out];
}

export function extractQuestionIdentifiers(question: string): string[] {
  const ids = new Set<string>();
  for (const match of question.matchAll(UUID_RE)) {
    ids.add(match[0]!.toLowerCase());
  }
  for (const match of question.matchAll(QUOTED_RE)) {
    ids.add(match[0]!);
  }
  for (const match of question.matchAll(NUMBER_TOKEN_RE)) {
    ids.add(match[0]!);
  }
  for (const token of tokensWithDigit(question)) {
    ids.add(token);
  }
  return [...ids];
}

export function rewriteDroppedIdentifiers(original: string, rewritten: string): boolean {
  const required = extractQuestionIdentifiers(original);
  const haystack = rewritten.toLowerCase();
  return required.some((id) => {
    if (id.startsWith('"')) {
      return !rewritten.includes(id);
    }
    return !haystack.includes(id.toLowerCase());
  });
}

export function searchQueryFromRewrite(question: string, rewrite: string): string {
  const candidate = rewrite.trim();
  if (!candidate || candidate.length > 500 || /[\r\n|]|```|\]\(/.test(candidate)) {
    return question;
  }
  return rewriteDroppedIdentifiers(question, candidate) ? question : candidate;
}

export function priorUserQuestionsForCondense(questions: readonly string[]): string[] {
  return questions
    .slice(-MAX_PRIOR_QUESTIONS)
    .map((q) => (q.length > EARLIER_QUESTION_MAX ? q.slice(0, EARLIER_QUESTION_MAX) : q));
}
