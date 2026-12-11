import { describe, expect, it } from "vitest";
import { SourceLocationSchema } from "@rag/shared";
import { extractAndChunk } from "./extract-and-chunk.js";
import { ExtractionFailedError } from "./errors.js";
import { splitByTokenBudget } from "./tokens.js";

describe("extractAndChunk markdown text csv", () => {
  it("markdown respects fences, escapes, heading path, and line spans", async () => {
    const md = `# Title

\# not a heading

| a | b |
| --- | --- |
| 1 | 2 |

\`\`\`
# inside fence
| fake | table |
\`\`\`

Body line
`;
    const result = await extractAndChunk({
      filename: "doc.md",
      bytes: new TextEncoder().encode(md),
      format: "markdown",
    });
    const body = result.chunks.find((c) => c.sourceExcerpt.includes("Body line"));
    expect(body?.location).toMatchObject({
      kind: "markdown",
      heading: "Title",
    });
    expect(body?.retrievalText).toContain("Heading: Title");
    expect(body?.sourceExcerpt).not.toContain("Heading: Title");
    const fenceChunk = result.chunks.find((c) => c.sourceExcerpt.includes("inside fence"));
    expect(fenceChunk?.sourceExcerpt).toContain("| fake | table |");
    for (const chunk of result.chunks) {
      SourceLocationSchema.parse(chunk.location);
      expect(chunk.highlightable).toBe(true);
    }
  });

  it("text uses original line spans", async () => {
    const source = "line one\nline two\n\nline four";
    const result = await extractAndChunk({
      filename: "f.txt",
      bytes: new TextEncoder().encode(source),
      format: "text",
      chunking: { targetTokens: 1, maxTokens: 800 },
    });
    const four = result.chunks.find((c) => c.sourceExcerpt === "line four");
    expect(four?.location).toEqual({ kind: "text", lineStart: 4, lineEnd: 4 });
  });

  it("keeps the blank line between text paragraphs in one chunk", async () => {
    const source = "line one\n\nline three";
    const result = await extractAndChunk({
      filename: "gap.txt",
      bytes: new TextEncoder().encode(source),
      format: "text",
      chunking: { targetTokens: 800, maxTokens: 800 },
    });
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]?.sourceExcerpt).toBe(source);
    expect(result.chunks[0]?.location).toEqual({ kind: "text", lineStart: 1, lineEnd: 3 });
  });

  it("markdown later chunk under heading includes Heading line in retrievalText only", async () => {
    const md = `# Section

${"paragraph ".repeat(80)}

Tail line`;
    const result = await extractAndChunk({
      filename: "split.md",
      bytes: new TextEncoder().encode(md),
      format: "markdown",
      chunking: { targetTokens: 50, maxTokens: 800 },
    });
    const tail = result.chunks.find((c) => c.sourceExcerpt.includes("Tail line"));
    expect(tail).toBeDefined();
    expect(tail?.retrievalText).toContain("Heading: Section");
    expect(tail?.sourceExcerpt).not.toContain("Heading:");
  });

  it("csv packs multiple rows in one chunk without blank lines between excerpts", async () => {
    const csv = "id,name\n1,a\n2,b\n3,c";
    const result = await extractAndChunk({
      filename: "tight.csv",
      bytes: new TextEncoder().encode(csv),
      format: "csv",
      chunking: { targetTokens: 800, maxTokens: 800 },
    });
    expect(result.chunks.length).toBe(1);
    expect(result.chunks[0]?.sourceExcerpt).toBe("id,name\n1,a\n2,b\n3,c");
    expect(result.chunks[0]?.retrievalText).not.toContain("Columns:");
  });

  it("csv handles quotes and multiline logical records", async () => {
    const csv = `h1,h2\n"quoted,comma",ok\n"line1\nline2",end`;
    const result = await extractAndChunk({
      filename: "rows.csv",
      bytes: new TextEncoder().encode(csv),
      format: "csv",
      chunking: { targetTokens: 1, maxTokens: 800 },
    });
    expect(result.chunks.length).toBe(3);
    const multi = result.chunks.find((c) => c.sourceExcerpt.includes("line1"));
    expect(multi?.location).toEqual({ kind: "csv", rowStart: 3, rowEnd: 3 });
    expect(multi?.retrievalText).toContain("Columns: h1,h2");
    expect(multi?.sourceExcerpt).not.toContain("Columns:");
  });

  it("splits units larger than maxTokens without dropping tail", async () => {
    const word = "abcdefghij ";
    const big = word.repeat(400);
    const parts = splitByTokenBudget(big.trim(), 50);
    expect(parts.join("")).toBe(big.trim());
    const result = await extractAndChunk({
      filename: "big.txt",
      bytes: new TextEncoder().encode(big),
      format: "text",
      chunking: { targetTokens: 50, maxTokens: 50 },
    });
    const joined = result.chunks.map((c) => c.sourceExcerpt).join("");
    expect(joined.replace(/\n\n/g, "\n").trim()).toBe(big.trim());
    expect(result.chunks.length).toBeGreaterThan(1);
  });

  it("rejects unsupported runtime format with ExtractionFailedError", async () => {
    await expect(
      extractAndChunk({
        filename: "x.bin",
        bytes: new Uint8Array([1, 2, 3]),
        format: "docx" as "pdf",
      }),
    ).rejects.toMatchObject({
      classification: "unsupported_format",
      retryable: false,
      pageNumber: null,
    } satisfies Partial<ExtractionFailedError>);
  });
});