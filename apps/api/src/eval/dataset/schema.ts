import { SourceLocationSchema } from "@rag/shared";
import { z } from "zod";

export const CATEGORIES = [
  "single_fact",
  "table_cell",
  "multi_page_table",
  "exact_identifier",
  "paraphrased",
  "multi_chunk",
  "aggregation",
  "version_currency",
  "conflict",
  "unanswerable",
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CorpusSchema = z.object({
  documents: z.array(
    z.object({
      key: z.string().min(1),
      title: z.string().min(1),
      format: z.enum(["pdf", "markdown", "text", "csv"]),
      synthetic: z.boolean().optional(),
      versions: z
        .array(
          z.object({
            version: z.number().int().positive(),
            file: z.string().min(1),
            note: z.string().optional(),
          }),
        )
        .min(1),
    }),
  ),
});
export type Corpus = z.infer<typeof CorpusSchema>;

const GoldSpanSchema = z.object({
  doc: z.string().min(1),
  version: z.number().int().positive().default(1),
  location: SourceLocationSchema,
  quote: z.string().min(1),
});

const ForbiddenSpanSchema = z.object({
  doc: z.string().min(1),
  version: z.number().int().positive(),
  location: SourceLocationSchema,
  quote: z.string().min(1),
});

const ExpectedSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("value"),
    value: z.string().min(1),
    aliases: z.array(z.string().min(1)).optional(),
    /** True when the value is computed from the spans (sum, count) and need not appear verbatim. */
    computed: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("text"), reference: z.string().min(1) }),
  z.object({ kind: z.literal("abstain"), absentTerms: z.array(z.string().min(1)).min(1) }),
  z.object({ kind: z.literal("conflict"), values: z.array(z.string().min(1)).min(2) }),
]);

export const QuestionSchema = z.object({
  id: z.string().regex(/^[a-z_]+-\d{2}$/),
  category: z.enum(CATEGORIES),
  tags: z.array(z.string()).default([]),
  split: z.enum(["dev", "holdout"]),
  question: z.string().min(8),
  scope: z.array(z.string().min(1)).min(1),
  expected: ExpectedSchema,
  goldSpans: z.array(GoldSpanSchema),
  forbiddenSpans: z.array(ForbiddenSpanSchema).optional(),
  /** Who drafted it (model or person). Informational. */
  draftedBy: z.string().optional(),
  /** Set by a human reviewer. Required for the final dataset. */
  review: z.object({ by: z.string().min(1), date: z.string().min(1) }).nullable().default(null),
});

export type Question = z.infer<typeof QuestionSchema>;
export const QuestionListSchema = z.array(QuestionSchema);
