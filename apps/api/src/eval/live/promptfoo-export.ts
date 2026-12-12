import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVAL_DIR } from "./config.js";

/**
 * Turns a finished `eval:live` run into a replay project for the promptfoo viewer.
 * No model call happens in promptfoo: each test replays the stored retrieval result and the
 * assertions read the scores computed by our harness.
 * Usage: tsx promptfoo-export.ts [run-dir]   (defaults to the newest run)
 */
const PROMPTFOO_VERSION = "0.120.18";

type StoredResult = {
  id: string;
  category: string;
  split: string;
  scope: string[];
  answerable: boolean;
  scores: Record<string, Record<string, number>> | null;
  leaksForbidden: boolean;
  rerankApplied: boolean;
  top8: { doc: string; version: number; location: unknown; relevant: boolean; preview: string }[];
};

function newestRun(): string {
  const runs = path.join(EVAL_DIR, "runs");
  const names = existsSync(runs) ? readdirSync(runs).sort() : [];
  const last = names[names.length - 1];
  if (!last) {
    throw new Error("no runs found; run `pnpm --filter @rag/api eval:live` first");
  }
  return path.join(runs, last);
}

function main(): void {
  const runDir = process.argv[2] ? path.resolve(process.argv[2]) : newestRun();
  const run = JSON.parse(readFileSync(path.join(runDir, "results.json"), "utf8")) as {
    meta: { config: string };
    results: StoredResult[];
  };
  const out = path.join(runDir, "promptfoo");
  mkdirSync(out, { recursive: true });

  const replay: Record<string, StoredResult> = {};
  for (const result of run.results) {
    replay[result.id] = result;
  }
  writeFileSync(path.join(out, "replay.json"), JSON.stringify(replay));

  writeFileSync(
    path.join(out, "provider.js"),
    `const replay = require("./replay.json");
module.exports = class ReplayProvider {
  id() { return "replay:${run.meta.config}"; }
  async callApi(_prompt, context) {
    const r = replay[context.vars.id];
    if (!r) return { error: "unknown question id " + context.vars.id };
    const lines = r.top8.map((c, i) => (i + 1) + ". " + (c.relevant ? "[RELEVANT] " : "") + c.doc + " v" + c.version + " " + JSON.stringify(c.location) + " :: " + c.preview);
    return { output: lines.join("\\n"), metadata: r };
  }
};
`,
  );

  writeFileSync(
    path.join(out, "assert.js"),
    `// Reads the scores our harness already computed. Answerable questions pass when the right evidence is in the top 8.
module.exports = (_output, context) => {
  const r = context.providerResponse && context.providerResponse.metadata;
  if (!r) return { pass: false, score: 0, reason: "no stored result" };
  if (r.leaksForbidden) return { pass: false, score: 0, reason: "superseded or forbidden text in the top 8" };
  if (!r.answerable) return { pass: true, score: 1, reason: "unanswerable: abstention is scored in a later slice" };
  const s = r.scores.reranked;
  const named = { recallAt8: s.recallAt8, mrr: s.mrr, ndcgAt8: s.ndcgAt8, precisionAt8: s.precisionAt8 };
  return { pass: s.recallAt8 === 1, score: s.recallAt8, namedScores: named, reason: "recall@8 " + s.recallAt8.toFixed(2) + ", MRR " + s.mrr.toFixed(2) + (r.rerankApplied ? "" : " (rerank fell back to RRF)") };
};
`,
  );

  const tests = run.results
    .map(
      (r) =>
        `  - description: ${JSON.stringify(`${r.id} (${r.category}, ${r.split})`)}\n    vars:\n      id: ${JSON.stringify(r.id)}\n      question: ${JSON.stringify(r.id)}\n    assert:\n      - type: javascript\n        value: file://assert.js`,
    )
    .join("\n");
  writeFileSync(
    path.join(out, "promptfooconfig.yaml"),
    `description: ${JSON.stringify(`Live retrieval eval replay: ${run.meta.config}`)}\nprompts:\n  - "{{id}}"\nproviders:\n  - file://provider.js\ntests:\n${tests}\n`,
  );

  console.log(`wrote ${out}`);
  console.log(`view: cd "${out}" && PROMPTFOO_DISABLE_TELEMETRY=1 PROMPTFOO_DISABLE_UPDATE=1 npx promptfoo@${PROMPTFOO_VERSION} eval -c promptfooconfig.yaml --no-cache --no-share && PROMPTFOO_DISABLE_TELEMETRY=1 npx promptfoo@${PROMPTFOO_VERSION} view`);
}

main();
