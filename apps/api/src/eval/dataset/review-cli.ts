import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { compareCrossAnswer, type CrossAnswer } from "./crosscheck.js";
import { DATASET_DIR } from "./corpus.js";
import { QuestionListSchema, type Question } from "./schema.js";

/**
 * Writes eval/dataset/review-sheet.md for the human review step.
 * Usage: tsx review-cli.ts [path/to/crosscheck-answers.json]
 */
function loadDrafts(): Question[] {
  const dir = path.join(DATASET_DIR, "drafts");
  const out: Question[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith(".json")) {
      out.push(...QuestionListSchema.parse(JSON.parse(readFileSync(path.join(dir, name), "utf8"))));
    }
  }
  return out;
}

function expectedText(q: Question): string {
  const e = q.expected;
  switch (e.kind) {
    case "value":
      return `${e.value}${e.computed ? " (computed)" : ""}${e.aliases?.length ? ` [aliases: ${e.aliases.join(", ")}]` : ""}`;
    case "text":
      return e.reference;
    case "abstain":
      return `ABSTAIN (absent: ${e.absentTerms.join(", ")})`;
    case "conflict":
      return `CONFLICT: ${e.values.join(" vs ")}`;
  }
}

function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function loc(q: Question["goldSpans"][number]["location"]): string {
  switch (q.kind) {
    case "pdf":
      return `p.${q.pageStart}${q.pageEnd !== q.pageStart ? `-${q.pageEnd}` : ""}`;
    case "csv":
      return `row ${q.rowStart}${q.rowEnd !== q.rowStart ? `-${q.rowEnd}` : ""}`;
    default:
      return `L${q.lineStart}${q.lineEnd !== q.lineStart ? `-${q.lineEnd}` : ""}`;
  }
}

function main(): void {
  const crossPath = process.argv[2];
  const cross = new Map<string, CrossAnswer>();
  if (crossPath && existsSync(crossPath)) {
    for (const answer of JSON.parse(readFileSync(crossPath, "utf8")) as CrossAnswer[]) {
      cross.set(answer.id, answer);
    }
  }
  const questions = loadDrafts();
  const byCategory = new Map<string, Question[]>();
  for (const q of questions) {
    byCategory.set(q.category, [...(byCategory.get(q.category) ?? []), q]);
  }

  const lines: string[] = [
    "# Eval question review sheet",
    "",
    "Generated. Mark decisions in `review-decisions.json` (see bottom). Per category keep **5**: **3 `dev`** and **2 `holdout`**.",
    "",
    "Cross-check = an independent model answered the question from the scoped text without seeing the gold answer. `disagree` means look closely: either the gold is wrong or the question is ambiguous.",
    "",
  ];
  let disagree = 0;
  for (const [category, list] of byCategory) {
    lines.push(`## ${category} (${list.length} drafts)`, "");
    for (const q of list) {
      const ans = cross.get(q.id);
      const agreement = compareCrossAnswer(q, ans);
      if (agreement === "disagree") disagree++;
      lines.push(`### ${q.id}  \`${agreement}\``);
      lines.push(`- **Q:** ${q.question}`);
      lines.push(`- **Scope:** ${q.scope.join(", ")}${q.tags.length ? `  |  tags: ${q.tags.join(", ")}` : ""}`);
      lines.push(`- **Gold answer:** ${expectedText(q)}`);
      for (const s of q.goldSpans) {
        lines.push(`  - gold ${s.doc} v${s.version} ${loc(s.location)}: “${oneLine(s.quote)}”`);
      }
      for (const s of q.forbiddenSpans ?? []) {
        lines.push(`  - forbidden ${s.doc} v${s.version} ${loc(s.location)}: “${oneLine(s.quote)}”`);
      }
      if (ans) {
        lines.push(`- **Cross-check (${ans.status}):** ${oneLine(ans.answer || "(no answer)")}`);
      }
      lines.push("");
    }
  }
  lines.push(
    "## Decisions file",
    "",
    "Create `apps/api/eval/dataset/review-decisions.json`:",
    "",
    "```json",
    JSON.stringify({ reviewer: "your name", date: "YYYY-MM-DD", decisions: { "single_fact-01": "dev", "single_fact-02": "holdout", "single_fact-03": "drop" } }, null, 2),
    "```",
    "",
    "Edit any draft file in `drafts/` to fix a question or its gold, then run `pnpm eval:dataset:validate`. Finish with `pnpm eval:dataset:finalize`.",
    "",
  );
  const out = path.join(DATASET_DIR, "review-sheet.md");
  writeFileSync(out, lines.join("\n"));
  console.log(`wrote ${out}: ${questions.length} questions, ${disagree} cross-check disagreements`);
}

main();
