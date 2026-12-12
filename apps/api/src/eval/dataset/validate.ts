import type { Corpus, Question } from "./schema.js";
import { CATEGORIES } from "./schema.js";
import { allText, docVersionKey, normalizeForMatch, textAtLocation, type CorpusText } from "./corpus.js";

export type Issue = { id: string; message: string };

export type ValidateOptions = {
  /** Enforce the final-dataset rules: 5 per category, 3 dev / 2 holdout, human review recorded. */
  final: boolean;
};

const MAX_RANGE_UNITS = 60;

function locationSize(q: Question["goldSpans"][number]["location"]): number {
  switch (q.kind) {
    case "pdf":
      return q.pageEnd - q.pageStart + 1;
    case "csv":
      return q.rowEnd - q.rowStart + 1;
    default:
      return q.lineEnd - q.lineStart + 1;
  }
}

function checkSpan(
  id: string,
  label: string,
  span: { doc: string; version: number; location: Question["goldSpans"][number]["location"]; quote: string },
  corpus: Corpus,
  text: CorpusText,
  issues: Issue[],
): void {
  const doc = corpus.documents.find((d) => d.key === span.doc);
  if (!doc) {
    issues.push({ id, message: `${label}: unknown document "${span.doc}"` });
    return;
  }
  const docText = text.get(docVersionKey(span.doc, span.version));
  if (!docText) {
    issues.push({ id, message: `${label}: ${span.doc} v${span.version} is not available` });
    return;
  }
  const covered = textAtLocation(docText, span.location);
  if (covered === null) {
    issues.push({ id, message: `${label}: location ${JSON.stringify(span.location)} does not fit ${span.doc} (${docText.format})` });
    return;
  }
  if (locationSize(span.location) > MAX_RANGE_UNITS) {
    issues.push({ id, message: `${label}: location spans more than ${MAX_RANGE_UNITS} units; tighten it` });
  }
  if (!normalizeForMatch(covered).includes(normalizeForMatch(span.quote))) {
    issues.push({ id, message: `${label}: quote is not verbatim in ${span.doc} v${span.version} at ${JSON.stringify(span.location)}` });
  }
}

export function validateQuestions(
  questions: readonly Question[],
  corpus: Corpus,
  text: CorpusText,
  options: ValidateOptions,
): Issue[] {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const keys = new Set(corpus.documents.map((d) => d.key));

  for (const q of questions) {
    if (seen.has(q.id)) {
      issues.push({ id: q.id, message: "duplicate id" });
    }
    seen.add(q.id);

    if (!q.id.startsWith(`${q.category}-`)) {
      issues.push({ id: q.id, message: `id prefix must match category "${q.category}"` });
    }
    for (const doc of q.scope) {
      if (!keys.has(doc)) {
        issues.push({ id: q.id, message: `scope references unknown document "${doc}"` });
      }
    }

    q.goldSpans.forEach((span, i) => {
      checkSpan(q.id, `goldSpans[${i}]`, span, corpus, text, issues);
      if (!q.scope.includes(span.doc)) {
        issues.push({ id: q.id, message: `goldSpans[${i}] document ${span.doc} is not in scope` });
      }
    });
    q.forbiddenSpans?.forEach((span, i) => checkSpan(q.id, `forbiddenSpans[${i}]`, span, corpus, text, issues));

    const spanQuotes = q.goldSpans.map((s) => normalizeForMatch(s.quote));
    const exp = q.expected;

    if (exp.kind === "abstain") {
      if (q.goldSpans.length > 0) {
        issues.push({ id: q.id, message: "abstain question must have no goldSpans" });
      }
      for (const doc of q.scope) {
        for (const [key, docText] of text) {
          if (!key.startsWith(`${doc}@`)) continue;
          const haystack = normalizeForMatch(allText(docText)).toLowerCase();
          for (const term of exp.absentTerms) {
            if (haystack.includes(normalizeForMatch(term).toLowerCase())) {
              issues.push({ id: q.id, message: `absent term "${term}" appears in ${key}` });
            }
          }
        }
      }
    } else if (q.goldSpans.length === 0) {
      issues.push({ id: q.id, message: "answerable question needs at least one goldSpan" });
    }

    if (exp.kind === "value" && !exp.computed) {
      const wanted = [exp.value, ...(exp.aliases ?? [])].map(normalizeForMatch);
      if (!wanted.some((w) => spanQuotes.some((quote) => quote.includes(w)))) {
        issues.push({ id: q.id, message: `expected value "${exp.value}" does not appear in any goldSpan quote (set computed: true if derived)` });
      }
    }

    if (exp.kind === "conflict") {
      const docs = new Set(q.goldSpans.map((s) => s.doc));
      if (docs.size < 2) {
        issues.push({ id: q.id, message: "conflict question needs goldSpans from at least two documents" });
      }
      for (const value of exp.values) {
        if (!spanQuotes.some((quote) => quote.includes(normalizeForMatch(value)))) {
          issues.push({ id: q.id, message: `conflict value "${value}" does not appear in any goldSpan quote` });
        }
      }
    }

    if (q.category === "version_currency") {
      const forbidden = q.forbiddenSpans ?? [];
      if (forbidden.length === 0) {
        issues.push({ id: q.id, message: "version_currency question needs forbiddenSpans from the superseded version" });
      }
      for (const span of q.goldSpans) {
        const doc = corpus.documents.find((d) => d.key === span.doc);
        const latest = Math.max(...(doc?.versions.map((v) => v.version) ?? [1]));
        if (span.version !== latest) {
          issues.push({ id: q.id, message: `version_currency goldSpans must use the latest version (${latest})` });
        }
      }
    }

    if (q.category === "conflict" && exp.kind !== "conflict") {
      issues.push({ id: q.id, message: "conflict category requires expected.kind = conflict" });
    }
    if (q.category === "unanswerable" && exp.kind !== "abstain") {
      issues.push({ id: q.id, message: "unanswerable category requires expected.kind = abstain" });
    }

    if (options.final && !q.review) {
      issues.push({ id: q.id, message: "missing human review sign-off" });
    }
  }

  if (options.final) {
    for (const category of CATEGORIES) {
      const inCategory = questions.filter((q) => q.category === category);
      const dev = inCategory.filter((q) => q.split === "dev").length;
      const holdout = inCategory.filter((q) => q.split === "holdout").length;
      if (inCategory.length !== 5 || dev !== 3 || holdout !== 2) {
        issues.push({
          id: category,
          message: `final dataset needs 5 questions (3 dev, 2 holdout); found ${inCategory.length} (${dev} dev, ${holdout} holdout)`,
        });
      }
    }
  }

  return issues;
}
