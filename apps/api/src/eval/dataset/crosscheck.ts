import { normalizeForMatch } from "./corpus.js";
import type { Question } from "./schema.js";

export type CrossAnswer = {
  id: string;
  status: "answered" | "abstained" | "conflict";
  answer: string;
  evidence?: string;
};

export type Agreement = "agree" | "disagree" | "needs_human";

function normalizeValue(text: string): string {
  return normalizeForMatch(text)
    .toLowerCase()
    .replace(/[$,]/g, "")
    .replace(/(\d)\.0+\b/g, "$1")
    .replace(/(\d\.\d*?)0+\b/g, "$1");
}

function containsValue(answer: string, value: string): boolean {
  const a = normalizeValue(answer);
  const v = normalizeValue(value);
  return v.length > 0 && a.includes(v);
}

/** Automatic comparison of an independent answer with a draft's expected answer. */
export function compareCrossAnswer(question: Question, answer: CrossAnswer | undefined): Agreement {
  if (!answer) {
    return "needs_human";
  }
  const exp = question.expected;
  switch (exp.kind) {
    case "abstain":
      return answer.status === "abstained" ? "agree" : "disagree";
    case "conflict": {
      return exp.values.every((value) => containsValue(answer.answer, value)) ? "agree" : "disagree";
    }
    case "value": {
      if (answer.status === "abstained") {
        return "disagree";
      }
      const wanted = [exp.value, ...(exp.aliases ?? [])];
      return wanted.some((value) => containsValue(answer.answer, value)) ? "agree" : "disagree";
    }
    case "text":
      return "needs_human";
    default:
      return "needs_human";
  }
}
