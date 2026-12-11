import { z } from "zod";

export const DOCUMENT_VERSION_STATUSES = [
  "queued",
  "processing",
  "ready",
  "superseded",
  "failed",
] as const;
export const DocumentVersionStatusSchema = z.enum(DOCUMENT_VERSION_STATUSES);
export type DocumentVersionStatus = z.infer<typeof DocumentVersionStatusSchema>;

export const INGEST_STAGES = [
  "queued",
  "extracting",
  "chunking",
  "embedding",
  "briefing",
  "ready",
] as const;
export const IngestStageSchema = z.enum(INGEST_STAGES);
export type IngestStage = z.infer<typeof IngestStageSchema>;

export const ANSWER_STATUSES = [
  "answered",
  "abstained",
  "conflict_flagged",
  "interrupted",
] as const;
export const AnswerStatusSchema = z.enum(ANSWER_STATUSES);
export type AnswerStatus = z.infer<typeof AnswerStatusSchema>;

export const EXTRACTION_SOURCES = ["verbatim", "vision_extracted"] as const;
export const ExtractionSourceSchema = z.enum(EXTRACTION_SOURCES);
export type ExtractionSource = z.infer<typeof ExtractionSourceSchema>;

const positiveInt = z.number().int().positive();

const PdfSourceLocationSchema = z.object({
  kind: z.literal("pdf"),
  pageStart: positiveInt,
  pageEnd: positiveInt,
});

const MarkdownSourceLocationSchema = z.object({
  kind: z.literal("markdown"),
  lineStart: positiveInt,
  lineEnd: positiveInt,
  heading: z.string().optional(),
});

const TextSourceLocationSchema = z.object({
  kind: z.literal("text"),
  lineStart: positiveInt,
  lineEnd: positiveInt,
});

const CsvSourceLocationSchema = z.object({
  kind: z.literal("csv"),
  rowStart: positiveInt,
  rowEnd: positiveInt,
});

const SourceLocationBaseSchema = z.discriminatedUnion("kind", [
  PdfSourceLocationSchema,
  MarkdownSourceLocationSchema,
  TextSourceLocationSchema,
  CsvSourceLocationSchema,
]);

function refineOrderedRange(
  val: z.infer<typeof SourceLocationBaseSchema>,
  ctx: z.RefinementCtx,
): void {
  const pairs: Array<[string, number, number]> =
    val.kind === "pdf"
      ? [["pageStart", val.pageStart, val.pageEnd]]
      : val.kind === "csv"
        ? [["rowStart", val.rowStart, val.rowEnd]]
        : [["lineStart", val.lineStart, val.lineEnd]];

  for (const [label, start, end] of pairs) {
    if (start > end) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${label} must be <= end`,
        path: [label],
      });
    }
  }
}

export const SourceLocationSchema = SourceLocationBaseSchema.superRefine(refineOrderedRange);
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

const citationMarkerSchema = z.number().int().min(1).max(8);

const CitationSnapshotActiveSchema = z.object({
  sourceDeleted: z.literal(false),
  marker: citationMarkerSchema,
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  versionNumber: positiveInt,
  filename: z.string().min(1),
  title: z.string().min(1),
  location: SourceLocationSchema,
  extractionSource: ExtractionSourceSchema,
  verbatimQuote: z.string().min(1),
});

const CitationSnapshotDeletedSchema = z
  .object({
    sourceDeleted: z.literal(true),
    marker: citationMarkerSchema,
    documentId: z.string().uuid(),
    versionId: z.string().uuid(),
    versionNumber: positiveInt,
    filename: z.string().min(1),
    title: z.string().min(1),
    location: SourceLocationSchema,
    extractionSource: ExtractionSourceSchema,
    verbatimQuote: z.never().optional(),
  })
  .strict();

export const CitationSnapshotSchema = z.discriminatedUnion("sourceDeleted", [
  CitationSnapshotActiveSchema,
  CitationSnapshotDeletedSchema,
]);
export type CitationSnapshot = z.infer<typeof CitationSnapshotSchema>;

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

/** Per-turn chat scope: only explicit document IDs are carried on the request. */
export const ChatTurnScopeSchema = z.object({
  scopeDocumentIds: z.array(z.string().uuid()),
});
export type ChatTurnScope = z.infer<typeof ChatTurnScopeSchema>;