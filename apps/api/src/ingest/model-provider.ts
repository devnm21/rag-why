import { assertNever } from "@rag/shared";
import { z } from "zod";
import type { AppEnv } from "../config/env.js";
import { postJsonWithRetry } from "../rag/provider-http.js";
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

export function buildVisionPagePrompt(input: {
  pageNumber: number;
  reason: "table_structure" | "sparse_image";
  inheritedHeaderCells: readonly string[] | null;
}): string {
  switch (input.reason) {
    case "sparse_image":
      return `Transcribe all visible text and tables on page ${input.pageNumber} as clean GitHub-flavored Markdown. Preserve headings, paragraphs, and Markdown pipe tables where present. Omit code fences and commentary.`;
    case "table_structure": {
      const inherited =
        input.inheritedHeaderCells && input.inheritedHeaderCells.length > 0
          ? `If no header is visible on this page, return only body rows in this column order: ${input.inheritedHeaderCells.join(" | ")}`
          : "No inherited header.";
      return [
        `Return GitHub-flavored markdown for page ${input.pageNumber} (table_structure).`,
        "If this page contains a table, return only Markdown table rows. Include a header and separator for a header visible on this page. If this page contains multi-column prose or layout text with no table, reply with exactly NO_TABLE. Omit code fences and commentary.",
        inherited,
      ].join("\n");
    }
    default:
      return assertNever(input.reason);
  }
}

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
      const userText = buildVisionPagePrompt(input);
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
      const userText = buildVisionPagePrompt(input);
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
