import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DATASET_DIR } from "../dataset/corpus.js";

export const LiveConfigSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  chunking: z.object({
    targetTokens: z.number().int().positive(),
    maxTokens: z.number().int().positive(),
  }),
  /** When false the reranker is skipped and the fused (RRF) order is used. */
  rerank: z.boolean(),
});

export type LiveConfig = z.infer<typeof LiveConfigSchema>;

export const EVAL_DIR = path.resolve(DATASET_DIR, "..");

export function loadLiveConfig(name: string): LiveConfig {
  const file = path.join(EVAL_DIR, "configs", `${name}.json`);
  return LiveConfigSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}
