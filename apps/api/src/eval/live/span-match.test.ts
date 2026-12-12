import { describe, expect, it } from "vitest";
import { chunkRelevantToSpan, matchTokens, type GoldSpan, type RankedChunk } from "./span-match.js";

function span(overrides: Partial<GoldSpan> = {}): GoldSpan {
  return {
    doc: "d",
    version: 1,
    location: { kind: "text", lineStart: 10, lineEnd: 12 },
    quote: "A Pod is granted a term to terminate gracefully, which defaults to 30 seconds.",
    ...overrides,
  };
}

function chunk(overrides: Partial<RankedChunk> = {}): RankedChunk {
  return {
    chunkId: "c1",
    docKey: "d",
    version: 1,
    location: { kind: "text", lineStart: 8, lineEnd: 14 },
    extractionSource: "verbatim",
    sourceExcerpt: "Intro text. A Pod is granted a term to terminate gracefully, which defaults to 30 seconds. More.",
    ...overrides,
  };
}

describe("chunkRelevantToSpan", () => {
  it("matches a verbatim chunk that contains the quote", () => {
    expect(chunkRelevantToSpan(chunk(), span())).toBe(true);
  });

  it("rejects a different document, version, or non-overlapping location", () => {
    expect(chunkRelevantToSpan(chunk({ docKey: "x" }), span())).toBe(false);
    expect(chunkRelevantToSpan(chunk({ version: 2 }), span())).toBe(false);
    expect(chunkRelevantToSpan(chunk({ location: { kind: "text", lineStart: 40, lineEnd: 50 } }), span())).toBe(false);
  });

  it("accepts a quote split across a chunk boundary when half of it is present", () => {
    const half = chunk({ sourceExcerpt: "Tail. A Pod is granted a term to terminate gracefully, which" });
    expect(chunkRelevantToSpan(half, span())).toBe(true);
    const unrelated = chunk({ sourceExcerpt: "Nothing relevant here at all." });
    expect(chunkRelevantToSpan(unrelated, span())).toBe(false);
  });

  describe("vision-read PDF rows", () => {
    const pdfSpan: GoldSpan = {
      doc: "fees",
      version: 2,
      location: { kind: "pdf", pageStart: 1, pageEnd: 1 },
      quote: "1011/2011/3011 1.16(a) Basic filing fee - Utility (paper filing also 350.00 140.00 70.00",
    };
    const vision = (excerpt: string, page = 1): RankedChunk => ({
      chunkId: "v",
      docKey: "fees",
      version: 2,
      location: { kind: "pdf", pageStart: page, pageEnd: page },
      extractionSource: "vision_extracted",
      sourceExcerpt: excerpt,
    });

    it("matches the Markdown row for the same fee", () => {
      const row = "| 1011/2011/3011 | 1.16(a) | Basic filing fee - Utility (paper filing also requires non-electronic filing fee under 1.16(t)) | 350.00 | 140.00 | 70.00 |";
      expect(chunkRelevantToSpan(vision(row), pdfSpan)).toBe(true);
    });

    it("rejects a neighbouring row that shares only generic words", () => {
      const row = "| 1012/2012/3012 | 1.16(b) | Basic filing fee - Design | 300.00 | 120.00 | 60.00 |";
      expect(chunkRelevantToSpan(vision(row), pdfSpan)).toBe(false);
    });

    it("rejects the right row on a different page", () => {
      const row = "| 1011/2011/3011 | 1.16(a) | Basic filing fee - Utility (paper filing also requires) | 350.00 | 140.00 | 70.00 |";
      expect(chunkRelevantToSpan(vision(row, 4), pdfSpan)).toBe(false);
    });
  });
});

describe("matchTokens", () => {
  it("drops Markdown table syntax and keeps numbers", () => {
    const tokens = matchTokens("| Fee | 350.00 |\n| --- | --- |");
    expect(tokens.has("350.00")).toBe(true);
    expect(tokens.has("|")).toBe(false);
    expect(tokens.has("---")).toBe(false);
  });
});
