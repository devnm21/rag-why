import type { DocumentSummary, DocumentVersionSummary } from "@rag/shared";

export const ALPHA_ID = "00000000-0000-4000-8000-00000000000a";
export const BETA_ID = "00000000-0000-4000-8000-00000000000b";
export const GAMMA_ID = "00000000-0000-4000-8000-00000000000c";
export const ALPHA_V1 = "00000000-0000-4000-8000-000000000011";
export const ALPHA_V2 = "00000000-0000-4000-8000-000000000012";
export const BETA_V1 = "00000000-0000-4000-8000-000000000021";
export const GAMMA_V1 = "00000000-0000-4000-8000-000000000031";

export function version(
  overrides: Partial<DocumentVersionSummary> = {},
): DocumentVersionSummary {
  return {
    id: ALPHA_V1,
    versionNumber: 1,
    status: "ready",
    ingestStage: "ready",
    sizeBytes: 1024,
    mimeType: "application/pdf",
    originalFilename: "alpha.pdf",
    pageCount: 12,
    failure: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    ...overrides,
  };
}

export function summary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: ALPHA_ID,
    title: "Alpha Report",
    filenameStem: "alpha",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
    activeVersion: version(),
    latestVersion: version(),
    brief: {
      summary: "A summary.",
      docType: "Policy",
      statedEffectiveDate: "1 Jan 2026",
      starterQuestions: ["What is covered?"],
    },
    ...overrides,
  };
}
