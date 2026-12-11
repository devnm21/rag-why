import { describe, expect, it } from "vitest";
import { CitationSnapshotSchema, SourceLocationSchema } from "./schemas.js";

describe("SourceLocationSchema", () => {
  it("rejects inverted PDF page ranges", () => {
    const result = SourceLocationSchema.safeParse({
      kind: "pdf",
      pageStart: 5,
      pageEnd: 2,
    });
    expect(result.success).toBe(false);
  });

  it("rejects zero or negative bounds", () => {
    expect(
      SourceLocationSchema.safeParse({ kind: "text", lineStart: 0, lineEnd: 1 }).success,
    ).toBe(false);
    expect(
      SourceLocationSchema.safeParse({ kind: "csv", rowStart: -1, rowEnd: 3 }).success,
    ).toBe(false);
  });

  it("accepts valid ordered ranges", () => {
    expect(
      SourceLocationSchema.safeParse({ kind: "markdown", lineStart: 1, lineEnd: 4 }).success,
    ).toBe(true);
  });
});

describe("CitationSnapshotSchema", () => {
  const base = {
    marker: 1,
    documentId: "11111111-1111-4111-8111-111111111111",
    versionId: "22222222-2222-4222-8222-222222222222",
    versionNumber: 1,
    filename: "policy.pdf",
    title: "Policy",
    location: { kind: "pdf" as const, pageStart: 1, pageEnd: 1 },
    extractionSource: "verbatim" as const,
  };

  it("rejects oversize marker", () => {
    expect(CitationSnapshotSchema.safeParse({ ...base, sourceDeleted: false, marker: 9 }).success).toBe(
      false,
    );
  });

  it("rejects deleted citation with quote", () => {
    const result = CitationSnapshotSchema.safeParse({
      ...base,
      sourceDeleted: true,
      verbatimQuote: "leaked",
    });
    expect(result.success).toBe(false);
  });

  it("rejects active citation without quote", () => {
    const result = CitationSnapshotSchema.safeParse({
      ...base,
      sourceDeleted: false,
    });
    expect(result.success).toBe(false);
  });

  it("accepts active and deleted shapes", () => {
    expect(
      CitationSnapshotSchema.safeParse({
        ...base,
        sourceDeleted: false,
        verbatimQuote: "exact text",
      }).success,
    ).toBe(true);
    expect(CitationSnapshotSchema.safeParse({ ...base, sourceDeleted: true }).success).toBe(true);
  });
});