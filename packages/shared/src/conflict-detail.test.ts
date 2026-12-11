import { describe, expect, it } from "vitest";
import { CitationSnapshotSchema } from "./schemas.js";
import { parseTurnConflictDetail } from "./conflict-detail.js";

const baseCitation = {
  sourceDeleted: false as const,
  documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  versionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  versionNumber: 1,
  filename: "a.pdf",
  title: "A",
  location: { kind: "pdf" as const, pageStart: 1, pageEnd: 1 },
  extractionSource: "verbatim" as const,
  verbatimQuote: "quote",
};

describe("parseTurnConflictDetail", () => {
  it("parses canonical Issue/Value table with markers in row order", () => {
    const content = [
      "| Issue | Value |",
      "| --- | --- |",
      "| Term cap | 100 USD [1] |",
      "| Term cap | 200 USD [2] |",
    ].join("\n");
    const citations = [
      CitationSnapshotSchema.parse({ ...baseCitation, marker: 1 }),
      CitationSnapshotSchema.parse({ ...baseCitation, marker: 2, verbatimQuote: "other" }),
    ];
    const detail = parseTurnConflictDetail({ content, citations });
    expect(detail).toEqual({
      issue: "Term cap",
      left: { marker: 1, value: "100 USD" },
      right: { marker: 2, value: "200 USD" },
    });
  });

  it("returns null when markers do not match citations", () => {
    const content = [
      "| Issue | Value |",
      "| --- | --- |",
      "| Term cap | 100 USD [1] |",
      "| Term cap | 200 USD [3] |",
    ].join("\n");
    const citations = [
      CitationSnapshotSchema.parse({ ...baseCitation, marker: 1 }),
      CitationSnapshotSchema.parse({ ...baseCitation, marker: 2 }),
    ];
    expect(parseTurnConflictDetail({ content, citations })).toBeNull();
  });
});