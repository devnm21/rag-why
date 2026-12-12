import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { loadEnv } from "../../config/env.js";
import { createDb, createPool } from "../../db/index.js";
import { runMigrations } from "../../db/migrate.js";
import { createIngestModelProvider } from "../../ingest/model-provider.js";
import { createChatModelsFromEnv } from "../../rag/chat-models.js";
import { assertEvalDatabaseName, connectAdminPool, dropEvalDatabase } from "../admin-connection.js";
import { DATASET_DIR, loadCorpusManifest } from "../dataset/corpus.js";
import { QuestionListSchema, type Question } from "../dataset/schema.js";
import { EvalCache } from "./cache.js";
import { EVAL_DIR, loadLiveConfig } from "./config.js";
import { buildWorld, rankQuestion, type Models } from "./harness.js";
import { aggregate, leaksForbidden, mean, scoreRanking, type Aggregate, type RankingScores } from "./metrics.js";
import { chunkRelevantToAny, type RankedChunk } from "./span-match.js";

type Leg = "dense" | "lexical" | "hybrid" | "reranked";
const LEGS: Leg[] = ["dense", "lexical", "hybrid", "reranked"];

type QuestionResult = {
  id: string;
  category: Question["category"];
  split: Question["split"];
  scope: string[];
  answerable: boolean;
  scores: Record<Leg, RankingScores> | null;
  leaksForbidden: boolean;
  rerankApplied: boolean;
  rerankProblem: string | null;
  rerankPoolSize: number;
  retrievalMs: number;
  top8: { chunkId: string; doc: string; version: number; location: unknown; source: string; relevant: boolean; preview: string }[];
};

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    config: get("--config") ?? "baseline",
    split: (get("--split") ?? "dev") as "dev" | "holdout" | "all",
    noCache: argv.includes("--no-cache"),
    limit: get("--limit") ? Number(get("--limit")) : undefined,
    ids: get("--ids")?.split(",").filter(Boolean),
  };
}

function pct(value: number): string {
  return Number.isNaN(value) ? "n/a" : value.toFixed(3);
}

function row(label: string, a: Aggregate): string {
  return `| ${label} | ${a.n} | ${pct(a.recallAt8)} | ${pct(a.recallAt25)} | ${pct(a.hitAt8)} | ${pct(a.mrr)} | ${pct(a.ndcgAt8)} | ${pct(a.precisionAt8)} |`;
}

const TABLE_HEAD =
  "| | n | recall@8 | recall@25 | hit@8 | MRR | nDCG@8 | precision@8 |\n|---|---|---|---|---|---|---|---|";

function percentile(sorted: number[], p: number): number {
  return sorted.length === 0 ? 0 : (sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] ?? 0);
}

function buildReport(
  meta: Record<string, unknown>,
  results: QuestionResult[],
  stats: unknown,
  cacheStats: { hits: number; misses: number },
): string {
  const answerable = results.filter((r) => r.answerable && r.scores);
  const lines: string[] = [`# Live eval report: ${String(meta.config)}`, ""];
  lines.push("```json", JSON.stringify(meta, null, 2), "```", "");

  lines.push("## Retrieval by leg (answerable questions)", "", TABLE_HEAD);
  for (const leg of LEGS) {
    lines.push(row(leg, aggregate(answerable.map((r) => r.scores![leg]))));
  }
  const lift = mean(answerable.map((r) => r.scores!.reranked.mrr - r.scores!.hybrid.mrr));
  const liftRecall = mean(answerable.map((r) => r.scores!.reranked.recallAt8 - r.scores!.hybrid.recallAt8));
  lines.push("", `Rerank lift over hybrid: MRR ${lift >= 0 ? "+" : ""}${pct(lift)}, recall@8 ${liftRecall >= 0 ? "+" : ""}${pct(liftRecall)}.`);
  const fellBack = results.filter((r) => !r.rerankApplied);
  lines.push(`Rerank fell back to RRF order on ${fellBack.length} of ${results.length} questions.`);
  for (const r of fellBack) {
    lines.push(`- ${r.id} (pool ${r.rerankPoolSize}): ${r.rerankProblem ?? "unknown"}`);
  }

  for (const leg of ["hybrid", "reranked"] as const) {
    lines.push("", `## ${leg} by category`, "", TABLE_HEAD);
    const categories = [...new Set(answerable.map((r) => r.category))].sort();
    for (const category of categories) {
      lines.push(row(category, aggregate(answerable.filter((r) => r.category === category).map((r) => r.scores![leg]))));
    }
  }

  lines.push("", "## reranked by document", "", TABLE_HEAD);
  const docKeys = [...new Set(answerable.flatMap((r) => r.scope))].sort();
  for (const doc of docKeys) {
    lines.push(row(doc, aggregate(answerable.filter((r) => r.scope.includes(doc)).map((r) => r.scores!.reranked))));
  }

  const forbidden = results.filter((r) => r.leaksForbidden);
  lines.push("", "## Safety", "");
  lines.push(`- Forbidden-span leakage (superseded or off-limits text in the reranked top 8): **${forbidden.length}** (must be 0)${forbidden.length ? ` — ${forbidden.map((r) => r.id).join(", ")}` : ""}`);

  const latencies = results.map((r) => r.retrievalMs).sort((a, b) => a - b);
  lines.push("", "## Operations", "");
  lines.push(`- retrieveScopedChunks latency ms: p50 ${percentile(latencies, 0.5).toFixed(1)}, p95 ${percentile(latencies, 0.95).toFixed(1)}`);
  lines.push(`- Model-call cache: ${cacheStats.hits} hits, ${cacheStats.misses} misses`);
  lines.push(`- Ingest: ${JSON.stringify(stats)}`);

  const misses = answerable.filter((r) => r.scores!.reranked.recallAt8 < 1);
  lines.push("", "## Questions with incomplete recall@8 (reranked)", "");
  for (const r of misses) {
    lines.push(`- ${r.id} (${r.category}): recall@8 ${pct(r.scores!.reranked.recallAt8)}, MRR ${pct(r.scores!.reranked.mrr)}`);
  }
  if (misses.length === 0) lines.push("- none");

  const unanswerable = results.filter((r) => !r.answerable);
  lines.push("", `## Unanswerable questions (${unanswerable.length})`, "", "Retrieval always returns candidates; abstention is decided later by the answerer and gate (slice E4).", "");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadLiveConfig(args.config);
  const corpus = loadCorpusManifest();

  const questionsPath = path.join(DATASET_DIR, "questions.json");
  const questionsRaw = readFileSync(questionsPath, "utf8");
  let questions = QuestionListSchema.parse(JSON.parse(questionsRaw));
  if (args.split !== "all") questions = questions.filter((q) => q.split === args.split);
  if (args.ids) questions = questions.filter((q) => args.ids?.includes(q.id));
  if (args.limit) questions = questions.slice(0, args.limit);

  const env = loadEnv();
  const cache = new EvalCache(path.join(EVAL_DIR, ".cache"), !args.noCache);
  const models: Models = {
    chat: createChatModelsFromEnv(env),
    ingest: createIngestModelProvider(env),
    cache,
    deployments: { embedding: env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT, mini: env.AZURE_OPENAI_MINI_DEPLOYMENT },
  };

  const admin = await connectAdminPool();
  const dbName = `rag_why_eval_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  assertEvalDatabaseName(dbName);
  let appPool: pg.Pool | undefined;
  try {
    await admin.pool.query(`CREATE DATABASE "${dbName}"`);
    const url = new URL(admin.connectionString);
    url.pathname = `/${dbName}`;
    await runMigrations(url.toString());
    appPool = createPool(url.toString());
    const db = createDb(appPool);

    console.log(`[live] ingesting corpus (config ${config.name}, ${questions.length} questions, split ${args.split})`);
    const world = await buildWorld(appPool, corpus, config, models);
    console.log(`[live] ingested ${world.stats.chunks} chunks (${world.stats.visionChunks} vision-read)`);

    const results: QuestionResult[] = [];
    for (const question of questions) {
      const rankings = await rankQuestion(question, world, db, config, models);
      const answerable = question.goldSpans.length > 0;
      const scores = answerable
        ? ({
            dense: scoreRanking(rankings.dense, question.goldSpans),
            lexical: scoreRanking(rankings.lexical, question.goldSpans),
            hybrid: scoreRanking(rankings.hybrid, question.goldSpans),
            reranked: scoreRanking(rankings.reranked, question.goldSpans),
          } satisfies Record<Leg, RankingScores>)
        : null;
      const top8: RankedChunk[] = rankings.reranked.slice(0, 8);
      results.push({
        id: question.id,
        category: question.category,
        split: question.split,
        scope: question.scope,
        answerable,
        scores,
        leaksForbidden: leaksForbidden(rankings.reranked, question.forbiddenSpans),
        rerankApplied: rankings.rerankApplied || !config.rerank,
        rerankProblem: rankings.rerankProblem,
        rerankPoolSize: rankings.rerankPoolSize,
        retrievalMs: rankings.retrievalMs,
        top8: top8.map((chunk) => ({
          chunkId: chunk.chunkId,
          doc: chunk.docKey,
          version: chunk.version,
          location: chunk.location,
          source: chunk.extractionSource,
          relevant: chunkRelevantToAny(chunk, question.goldSpans),
          preview: chunk.sourceExcerpt.replace(/\s+/g, " ").slice(0, 120),
        })),
      });
      process.stdout.write(".");
    }
    process.stdout.write("\n");

    const meta = {
      config: config.name,
      chunking: config.chunking,
      rerank: config.rerank,
      split: args.split,
      questions: results.length,
      datasetSha256: createHash("sha256").update(questionsRaw).digest("hex").slice(0, 16),
      deployments: { ...models.deployments, chat: env.AZURE_OPENAI_CHAT_DEPLOYMENT },
      startedAt: new Date().toISOString(),
    };
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = path.join(EVAL_DIR, "runs", `${stamp}-${config.name}`);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ meta, stats: world.stats, results }, null, 2));
    const report = buildReport(meta, results, world.stats, cache.stats());
    writeFileSync(path.join(outDir, "report.md"), report);
    console.log(report);
    console.log(`[live] wrote ${outDir}`);
  } finally {
    if (appPool) await appPool.end().catch(() => undefined);
    await dropEvalDatabase(admin.pool, dbName).catch((error) => console.error("[live] cleanup failed", error));
    await admin.pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error("[live] failed", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
