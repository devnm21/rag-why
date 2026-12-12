import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DATASET_DIR, loadCorpusManifest, loadCorpusText } from "./corpus.js";
import { QuestionListSchema, type Question } from "./schema.js";
import { validateQuestions } from "./validate.js";

const DecisionsSchema = z.object({
  reviewer: z.string().min(1),
  date: z.string().min(1),
  decisions: z.record(z.string(), z.enum(["dev", "holdout", "drop"])),
});

/** Builds questions.json from the drafts and the human decisions, then enforces the final rules. */
async function main(): Promise<void> {
  const decisions = DecisionsSchema.parse(
    JSON.parse(readFileSync(path.join(DATASET_DIR, "review-decisions.json"), "utf8")),
  );
  const draftsDir = path.join(DATASET_DIR, "drafts");
  const drafts: Question[] = [];
  for (const name of readdirSync(draftsDir).sort()) {
    if (name.endsWith(".json")) {
      drafts.push(...QuestionListSchema.parse(JSON.parse(readFileSync(path.join(draftsDir, name), "utf8"))));
    }
  }
  const ids = new Set(drafts.map((q) => q.id));
  for (const id of Object.keys(decisions.decisions)) {
    if (!ids.has(id)) {
      throw new Error(`decision for unknown question id "${id}"`);
    }
  }

  const kept: Question[] = [];
  for (const q of drafts) {
    const decision = decisions.decisions[q.id];
    if (decision === undefined) {
      throw new Error(`no decision recorded for ${q.id}; mark it dev, holdout, or drop`);
    }
    if (decision === "drop") continue;
    kept.push({ ...q, split: decision, review: { by: decisions.reviewer, date: decisions.date } });
  }

  // Final ids are renumbered per category so the file reads 01 to 05 in order.
  const counters = new Map<string, number>();
  const finalQuestions = kept.map((q) => {
    const n = (counters.get(q.category) ?? 0) + 1;
    counters.set(q.category, n);
    return { ...q, id: `${q.category}-${String(n).padStart(2, "0")}` };
  });

  const corpus = loadCorpusManifest();
  const text = await loadCorpusText(corpus);
  const issues = validateQuestions(finalQuestions, corpus, text, { final: true });
  if (issues.length > 0) {
    for (const issue of issues) console.error(`FAIL ${issue.id}: ${issue.message}`);
    process.exitCode = 1;
    return;
  }
  writeFileSync(path.join(DATASET_DIR, "questions.json"), `${JSON.stringify(finalQuestions, null, 2)}\n`);
  console.log(`wrote questions.json with ${finalQuestions.length} questions`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
