import { z } from "zod";
import { DocumentVersionStatusSchema, IngestStageSchema } from "./schemas.js";

export const DOCUMENT_FILE_KINDS = ["pdf", "md", "txt", "csv"] as const;
export const DocumentFileKindSchema = z.enum(DOCUMENT_FILE_KINDS);
export type DocumentFileKind = z.infer<typeof DocumentFileKindSchema>;

export const DOCUMENT_API_ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN_ORIGIN",
  "NOT_FOUND",
  "MISSING_FILE",
  "INVALID_MULTIPART",
  "INVALID_FILENAME",
  "UNSUPPORTED_FILE_TYPE",
  "EMPTY_FILE",
  "FILE_TOO_LARGE",
  "PDF_PASSWORD_PROTECTED",
  "PDF_CORRUPT",
  "PAGE_LIMIT_EXCEEDED",
  "DOCUMENT_QUOTA_EXCEEDED",
  "UNCHANGED_CONTENT",
  "DUPLICATE_PENDING_UPLOAD",
  "VERSION_NOT_RETRYABLE",
  "VERSION_NOT_LATEST",
  "RANGE_NOT_SATISFIABLE",
] as const;
export type DocumentApiErrorCode = (typeof DOCUMENT_API_ERROR_CODES)[number];

export const DocumentBriefSchema = z.object({
  summary: z.string(),
  docType: z.string(),
  statedEffectiveDate: z.string().nullable(),
  starterQuestions: z.array(z.string()),
});
export type DocumentBrief = z.infer<typeof DocumentBriefSchema>;

export const DocumentVersionSummarySchema = z.object({
  id: z.string().uuid(),
  versionNumber: z.number().int().positive(),
  status: DocumentVersionStatusSchema,
  ingestStage: IngestStageSchema,
  sizeBytes: z.number().int().nonnegative(),
  mimeType: z.string(),
  originalFilename: z.string(),
  pageCount: z.number().int().positive().nullable(),
  failure: z
    .object({
      message: z.string(),
      retryable: z.boolean(),
    })
    .nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type DocumentVersionSummary = z.infer<typeof DocumentVersionSummarySchema>;

export const DocumentSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  filenameStem: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  activeVersion: DocumentVersionSummarySchema.nullable(),
  latestVersion: DocumentVersionSummarySchema.nullable(),
  brief: DocumentBriefSchema.nullable(),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

export const DocumentListResponseSchema = z.object({
  documents: z.array(DocumentSummarySchema),
});
export type DocumentListResponse = z.infer<typeof DocumentListResponseSchema>;

export const DocumentDetailResponseSchema = z.object({
  document: DocumentSummarySchema,
});
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;

export const DocumentUploadAcceptedResponseSchema = z.object({
  document: DocumentSummarySchema,
});
export type DocumentUploadAcceptedResponse = z.infer<typeof DocumentUploadAcceptedResponseSchema>;

export const UploadPreflightFileSchema = z.object({
  kind: DocumentFileKindSchema,
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  pageCount: z.number().int().positive().nullable(),
});

export const UploadPreflightResponseSchema = z.object({
  filename: z.string(),
  suggestedTitle: z.string(),
  normalizedStem: z.string(),
  file: UploadPreflightFileSchema,
  matches: z.array(DocumentSummarySchema),
});
export type UploadPreflightResponse = z.infer<typeof UploadPreflightResponseSchema>;