import { z } from "zod";
import type { AppEnv } from "../config/env.js";
import {
  WorkerBriefModelSchema,
  formatBriefUserPrompt,
  validateWorkerBrief,
  type WorkerBrief,
} from "./worker-brief.js";
import { assertEmbeddingBatch } from "./embeddings.js";

export type IngestModelProvider = {
  extractPageImage(input: {
    png: Uint8Array;
    pageNumber: number;
    reason: "table_structure" | "sparse_image";
    inheritedHeaderCells: readonly string[] | null;
    signal?: AbortSignal;
  }): Promise<{ markdown: string }>;
  embed(input: {
    texts: readonly string[];
    signal?: AbortSignal;
  }): Promise<{ embeddings: number[][] }>;
  generateBrief(input: {
    filename: string;
    evidence: string;
    signal?: AbortSignal;
  }): Promise<WorkerBrief>;
};

const RETRY_STATUS = new Set([429, 500, 502, 503]);
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

export function createIngestModelProvider(env: AppEnv): IngestModelProvider {
  const azureConfigured =
    Boolean(env.AZURE_OPENAI_ENDPOINT?.trim()) && Boolean(env.AZURE_OPENAI_API_KEY?.trim());
  const openAiConfigured = Boolean(env.OPENAI_API_KEY?.trim());

  if (azureConfigured) {
    return createAzureProvider(env);
  }
  if (openAiConfigured) {
    return createOpenAiProvider(env);
  }
  throw new Error(
    "Ingest worker requires Azure OpenAI (endpoint + api-key) or OPENAI_API_KEY to be configured",
  );
}

function createAzureProvider(env: AppEnv): IngestModelProvider {
  const endpoint = env.AZURE_OPENAI_ENDPOINT?.replace(/\/$/, "") ?? "";
  const apiKey = env.AZURE_OPENAI_API_KEY ?? "";
  const apiVersion = env.AZURE_OPENAI_API_VERSION;
  const mini = env.AZURE_OPENAI_MINI_DEPLOYMENT;
  const embedDeployment = env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT;

  const chatUrl = `${endpoint}/openai/deployments/${encodeURIComponent(mini)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
  const embedUrl = `${endpoint}/openai/deployments/${encodeURIComponent(embedDeployment)}/embeddings?api-version=${encodeURIComponent(apiVersion)}`;

  return {
    async extractPageImage(input) {
      const inherited =
        input.inheritedHeaderCells && input.inheritedHeaderCells.length > 0
          ? `Inherited header cells (if body-only rows): ${input.inheritedHeaderCells.join(" | ")}`
          : "No inherited header.";
      const userText = [
        `Return GitHub-flavored markdown for page ${input.pageNumber} (${input.reason}).`,
        "Respond with a markdown table only (header, separator, body rows).",
        inherited,
      ].join("\n");
      const b64 = Buffer.from(input.png).toString("base64");
      const content = [
        { type: "text", text: userText },
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
      ];
      const markdown = await chatCompletionMarkdown(chatUrl, apiKey, "azure", content, input.signal);
      return { markdown };
    },
    async embed(input) {
      const body = {
        input: [...input.texts],
        model: embedDeployment,
        dimensions: 1536,
        encoding_format: "float",
      };
      const data = await postJsonWithRetry(
        embedUrl,
        { "api-key": apiKey, "content-type": "application/json" },
        body,
        input.signal,
      );
      const parsed = AzureEmbeddingResponseSchema.parse(data);
      const byIndex = new Map(parsed.data.map((row) => [row.index, row.embedding]));
      const embeddings = input.texts.map((_, index) => {
        const vector = byIndex.get(index);
        if (!vector) {
          throw new Error(`Missing embedding index ${index}`);
        }
        return vector;
      });
      return { embeddings: assertEmbeddingBatch(input.texts, { embeddings }) };
    },
    async generateBrief(input) {
      const prompt = formatBriefUserPrompt(input.filename, input.evidence);
      const content = await chatCompletionJson(
        chatUrl,
        apiKey,
        "azure",
        [
          {
            role: "system",
            content:
              "You write document briefs. Reply with JSON only matching the requested schema.",
          },
          { role: "user", content: prompt },
        ],
        input.signal,
      );
      const parsed = WorkerBriefModelSchema.parse(JSON.parse(content));
      return validateWorkerBrief(parsed);
    },
  };
}

function createOpenAiProvider(env: AppEnv): IngestModelProvider {
  const apiKey = env.OPENAI_API_KEY ?? "";
  const chatUrl = "https://api.openai.com/v1/chat/completions";
  const embedUrl = "https://api.openai.com/v1/embeddings";
  const miniModel = "gpt-4.1-mini";
  const embedModel = "text-embedding-3-small";

  return {
    async extractPageImage(input) {
      const inherited =
        input.inheritedHeaderCells && input.inheritedHeaderCells.length > 0
          ? `Inherited header cells: ${input.inheritedHeaderCells.join(" | ")}`
          : "No inherited header.";
      const userText = [
        `Return GitHub-flavored markdown for page ${input.pageNumber} (${input.reason}).`,
        "Respond with a markdown table only.",
        inherited,
      ].join("\n");
      const b64 = Buffer.from(input.png).toString("base64");
      const content = [
        { type: "text", text: userText },
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
      ];
      const markdown = await chatCompletionMarkdown(
        chatUrl,
        apiKey,
        "openai",
        content,
        input.signal,
      );
      return { markdown };
    },
    async embed(input) {
      const body = {
        input: [...input.texts],
        model: embedModel,
        dimensions: 1536,
        encoding_format: "float",
      };
      const data = await postJsonWithRetry(
        embedUrl,
        { Authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body,
        input.signal,
      );
      const parsed = OpenAiEmbeddingResponseSchema.parse(data);
      const byIndex = new Map(parsed.data.map((row) => [row.index, row.embedding]));
      const embeddings = input.texts.map((_, index) => {
        const vector = byIndex.get(index);
        if (!vector) {
          throw new Error(`Missing embedding index ${index}`);
        }
        return vector;
      });
      return { embeddings: assertEmbeddingBatch(input.texts, { embeddings }) };
    },
    async generateBrief(input) {
      const prompt = formatBriefUserPrompt(input.filename, input.evidence);
      const content = await chatCompletionJson(
        chatUrl,
        apiKey,
        "openai",
        [
          {
            role: "system",
            content:
              "You write document briefs. Reply with JSON only matching the requested schema.",
          },
          { role: "user", content: prompt },
        ],
        input.signal,
      );
      const parsed = WorkerBriefModelSchema.parse(JSON.parse(content));
      return validateWorkerBrief(parsed);
    },
  };
}

const AzureEmbeddingResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()),
    }),
  ),
});

const OpenAiEmbeddingResponseSchema = AzureEmbeddingResponseSchema;

async function chatCompletionMarkdown(
  url: string,
  key: string,
  kind: "azure" | "openai",
  userContent: unknown[],
  signal?: AbortSignal,
): Promise<string> {
  const headers: Record<string, string> =
    kind === "azure"
      ? { "api-key": key, "content-type": "application/json" }
      : { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  const body = {
    model: kind === "openai" ? "gpt-4.1-mini" : undefined,
    messages: [{ role: "user", content: userContent }],
    max_tokens: 4096,
    temperature: 0,
  };
  const data = await postJsonWithRetry(url, headers, body, signal);
  const parsed = ChatCompletionSchema.parse(data);
  const text = parsed.choices[0]?.message?.content;
  if (!text || text.trim().length === 0) {
    throw new Error("Empty vision completion");
  }
  return text;
}

async function chatCompletionJson(
  url: string,
  key: string,
  kind: "azure" | "openai",
  messages: unknown[],
  signal?: AbortSignal,
): Promise<string> {
  const headers: Record<string, string> =
    kind === "azure"
      ? { "api-key": key, "content-type": "application/json" }
      : { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  const body = {
    model: kind === "openai" ? "gpt-4.1-mini" : undefined,
    messages,
    max_tokens: 2048,
    temperature: 0,
    response_format: { type: "json_object" },
  };
  const data = await postJsonWithRetry(url, headers, body, signal);
  const parsed = ChatCompletionSchema.parse(data);
  const text = parsed.choices[0]?.message?.content;
  if (!text || text.trim().length === 0) {
    throw new Error("Empty brief completion");
  }
  return text;
}

const ChatCompletionSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string().nullable().optional(),
      }),
    }),
  ),
});

async function postJsonWithRetry(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) {
      throw new Error("aborted");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const linked = () => controller.abort();
    signal?.addEventListener("abort", linked, { once: true });
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (RETRY_STATUS.has(response.status) && attempt < MAX_ATTEMPTS - 1) {
          await sleep(250 * (attempt + 1));
          continue;
        }
        throw new Error(`Provider HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", linked);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Provider request failed");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}