import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it, vi } from "vitest";
import { SourceLocationSchema } from "@rag/shared";
import { extractAndChunk } from "./extract-and-chunk.js";
import { ExtractionFailedError } from "./errors.js";
import { buildVisionPagePrompt } from "./model-provider.js";
import type { VisionExtractor } from "./types.js";
import {
  buildMinimalPdf,
  mixedNativeTablePage,
  nativeTablePage,
  prosePage,
  sparseImagePage,
} from "./pdf/test-fixture-writer.js";

function visionReturning(markdown: string): VisionExtractor {
  return vi.fn(async () => ({ markdown }));
}

async function pngHasNonWhitePixels(png: Uint8Array): Promise<boolean> {
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] ?? 255;
    const g = data[i + 1] ?? 255;
    const b = data[i + 2] ?? 255;
    const a = data[i + 3] ?? 0;
    if (a > 0 && (r < 250 || g < 250 || b < 250)) {
      return true;
    }
  }
  return false;
}

describe("extractAndChunk PDF", () => {
  it("prose page is verbatim and does not call vision", async () => {
    const vision = visionReturning("");
    const bytes = buildMinimalPdf([
      prosePage(
        "Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima",
      ),
    ]);
    const result = await extractAndChunk({
      filename: "prose.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    expect(vision).not.toHaveBeenCalled();
    expect(result.chunks.length).toBeGreaterThan(0);
    const chunk = result.chunks[0];
    expect(chunk?.extractionSource).toBe("verbatim");
    expect(chunk?.highlightable).toBe(true);
    expect(chunk?.location).toEqual({ kind: "pdf", pageStart: 1, pageEnd: 1 });
    SourceLocationSchema.parse(chunk?.location);
  });

  it("short low-word page without image stays verbatim", async () => {
    const vision = visionReturning("");
    const bytes = buildMinimalPdf([prosePage("short text")]);
    await extractAndChunk({ filename: "short.pdf", bytes, format: "pdf", vision });
    expect(vision).not.toHaveBeenCalled();
  });

  it("scanned page uses vision sparse_image", async () => {
    const vision = visionReturning("| a |\n| --- |\n| 1 |");
    const bytes = buildMinimalPdf([sparseImagePage("lbl")]);
    const result = await extractAndChunk({
      filename: "scan.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    expect(vision).toHaveBeenCalledTimes(1);
    const call = vi.mocked(vision).mock.calls[0]?.[0];
    expect(call?.reason).toBe("sparse_image");
    expect(call?.png.length).toBeGreaterThan(100);
    expect(await pngHasNonWhitePixels(call?.png ?? new Uint8Array())).toBe(true);
    const chunk = result.chunks[0];
    expect(chunk?.extractionSource).toBe("vision_extracted");
    expect(chunk?.highlightable).toBe(false);
    expect(chunk?.location).toEqual({ kind: "pdf", pageStart: 1, pageEnd: 1 });
  });

  it("native text table PNG passed to vision contains rendered text pixels", async () => {
    const tableMd = `| ColA | ColB |\n| --- | --- |\n| 1 | 2 |`;
    const vision = visionReturning(tableMd);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["ColA", "ColB"],
        ["1", "2"],
        ["3", "4"],
        ["5", "6"],
      ]),
    ]);
    await extractAndChunk({ filename: "table.pdf", bytes, format: "pdf", vision });
    const png = vi.mocked(vision).mock.calls[0]?.[0].png;
    expect(png).toBeDefined();
    expect(await pngHasNonWhitePixels(png ?? new Uint8Array())).toBe(true);
  });

  it("native text table triggers table_structure vision", async () => {
    const tableMd = `| ColA | ColB |\n| --- | --- |\n| 1 | 2 |`;
    const vision = visionReturning(tableMd);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["ColA", "ColB"],
        ["1", "2"],
        ["3", "4"],
        ["5", "6"],
      ]),
    ]);
    await extractAndChunk({ filename: "table.pdf", bytes, format: "pdf", vision });
    expect(vision).toHaveBeenCalledTimes(1);
    expect(vi.mocked(vision).mock.calls[0]?.[0].reason).toBe("table_structure");
  });

  it("validates a vision table inside a single Markdown fence", async () => {
    const bytes = buildMinimalPdf([
      nativeTablePage([["Tier", "Fee (USD)"], ["Coral", "31"], ["Garnet", "17"], ["Indigo", "25"]]),
    ]);
    const vision = visionReturning("```markdown\n| Tier | Fee (USD) |\n| --- | --- |\n| Coral | 31 |\n```");
    const result = await extractAndChunk({ filename: "fees.pdf", bytes, format: "pdf", vision });

    expect(result.chunks[0]?.sourceExcerpt).toContain("| Coral | 31 |");
    expect(result.chunks[0]?.sourceExcerpt).not.toContain("```");
    expect(result.chunks[0]?.extractionSource).toBe("vision_extracted");
  });

  it.each(["| a2 | b2 |", "| H1 | H2 |\n| --- | --- |\n| a2 | b2 |"])(
    "keeps the inherited header in retrieval text only with continuation output %j", async (page2) => {
    const page1 = `| H1 | H2 |\n| --- | --- |\n| a | b |`;
    const vision = vi.fn(async (input) => {
      if (input.pageNumber === 1) {
        return { markdown: page1 };
      }
      return { markdown: page2 };
    });
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        ["a", "b"],
        ["c", "d"],
        ["e", "f"],
      ]),
      nativeTablePage([
        ["a2", "b2"],
        ["c2", "d2"],
        ["e2", "f2"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "two.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    const page2Chunk = result.chunks.find(
      (c) => c.location.kind === "pdf" && c.location.pageStart === 2,
    );
    expect(page2Chunk?.retrievalText).toContain("| H1 | H2 |");
    expect(page2Chunk?.retrievalText.match(/\| H1 \| H2 \|/g)?.length).toBe(1);
    expect(page2Chunk?.sourceExcerpt).not.toContain("H1");
    expect(page2Chunk?.location).toEqual({ kind: "pdf", pageStart: 2, pageEnd: 2 });
  });

  it("adjacent pages: repeating local header is not doubled with inherited header", async () => {
    const page1 = `| H1 | H2 |\n| --- | --- |\n| a | b |`;
    const page2 = `| H1 | H2 |\n| --- | --- |\n| a2 | b2 |`;
    const vision = vi.fn(async (input) => {
      if (input.pageNumber === 1) {
        return { markdown: page1 };
      }
      return { markdown: page2 };
    });
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        ["a", "b"],
        ["c", "d"],
        ["e", "f"],
      ]),
      nativeTablePage([
        ["H1", "H2"],
        ["a2", "b2"],
        ["c2", "d2"],
        ["e2", "f2"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "match-header.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    const page2Chunk = result.chunks.find(
      (c) => c.location.kind === "pdf" && c.location.pageStart === 2,
    );
    expect(page2Chunk?.retrievalText.match(/\| H1 \| H2 \|/g)?.length).toBe(1);
    expect(page2Chunk?.sourceExcerpt).toContain("| H1 | H2 |");
  });

  it("mismatched local header wins; inherited absent from page 2 retrieval and excerpt", async () => {
    const vision = vi.fn(async (input) => {
      if (input.pageNumber === 1) {
        return { markdown: `| A | B |\n| --- | --- |\n| 1 | 2 |` };
      }
      return { markdown: `| X | Y |\n| --- | --- |\n| 9 | 8 |` };
    });
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["A", "B"],
        ["1", "2"],
        ["3", "4"],
        ["5", "6"],
      ]),
      nativeTablePage([
        ["X", "Y"],
        ["9", "8"],
        ["7", "6"],
        ["5", "4"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "mismatch.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    const p2 = result.chunks.find(
      (c) => c.location.kind === "pdf" && c.location.pageStart === 2,
    );
    expect(p2?.retrievalText.includes("| A | B |")).toBe(false);
    expect(p2?.sourceExcerpt).toContain("| X | Y |");
  });

  it("normalizes unreadable vision cells to unknown", async () => {
    const vision = visionReturning(`| C1 | C2 |\n| --- | --- |\n| ? | x |`);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["C1", "C2"],
        ["?", "x"],
        ["y", "z"],
        ["a", "b"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "unknown.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    expect(result.chunks[0]?.sourceExcerpt).toContain("unknown");
  });

  it("vision callback throw yields vision_required_failed and no successful chunks", async () => {
    const vision = vi.fn(async () => {
      throw new Error("boom");
    });
    const bytes = buildMinimalPdf([sparseImagePage()]);
    await expect(
      extractAndChunk({ filename: "fail.pdf", bytes, format: "pdf", vision }),
    ).rejects.toMatchObject({
      classification: "vision_required_failed",
      retryable: true,
    } satisfies Partial<ExtractionFailedError>);
  });

  it("does not overlap page renders while vision is in flight", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const vision: VisionExtractor = async (input) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 5));
        return { markdown: `| H | V |\n| --- | --- |\n| ${input.pageNumber} | v |` };
      } finally {
        inFlight--;
      }
    };
    const bytes = buildMinimalPdf([
      sparseImagePage("a"),
      sparseImagePage("b"),
    ]);
    await extractAndChunk({ filename: "overlap.pdf", bytes, format: "pdf", vision });
    expect(maxInFlight).toBe(1);
  });

  it("mixed table page keeps caption and trailing prose as verbatim evidence", async () => {
    const visionMd = `| A | B | C |\n| --- | --- | --- |\n| 10 | 20 | 30 |\n| 40 | 50 | 60 |`;
    const vision = visionReturning(visionMd);
    const bytes = buildMinimalPdf([
      mixedNativeTablePage(
        "Table caption",
        [
          ["A", "B", "C"],
          ["10", "20", "30"],
          ["40", "50", "60"],
          ["70", "80", "90"],
        ],
        "Notes below the grid",
      ),
    ]);
    const result = await extractAndChunk({
      filename: "mixed.pdf",
      bytes,
      format: "pdf",
      vision,
    });
    const pageChunks = result.chunks.filter(
      (c) => c.location.kind === "pdf" && c.location.pageStart === 1,
    );
    const caption = pageChunks.find((c) => c.sourceExcerpt.includes("Table caption"));
    const trailing = pageChunks.find((c) => c.sourceExcerpt.includes("Notes below"));
    const visionChunk = pageChunks.find((c) => c.extractionSource === "vision_extracted");
    expect(caption?.extractionSource).toBe("verbatim");
    expect(caption?.highlightable).toBe(true);
    expect(trailing?.extractionSource).toBe("verbatim");
    expect(trailing?.highlightable).toBe(true);
    expect(visionChunk?.highlightable).toBe(false);
    expect(visionChunk?.sourceExcerpt).toContain("| 10 | 20 | 30 |");
    expect(visionChunk?.sourceExcerpt).not.toContain("Table caption");
    expect(pageChunks.some((c) => c.sourceExcerpt === "20")).toBe(false);
    expect(pageChunks.some((c) => c.sourceExcerpt.includes("| A | B | C |"))).toBe(true);
  });

  it("packs vision table rows on row boundaries with repeated retrieval headers", async () => {
    const rows = ["| r1 | v1 |", "| r2 | v2 |", "| r3 | v3 |", "| r4 | v4 |", "| r5 | v5 |"];
    const vision = visionReturning(`| H1 | H2 |\n| --- | --- |\n${rows.join("\n")}`);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        ["r1", "v1"],
        ["r2", "v2"],
        ["r3", "v3"],
        ["r4", "v4"],
        ["r5", "v5"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "row-pack.pdf",
      bytes,
      format: "pdf",
      vision,
      chunking: { targetTokens: 12, maxTokens: 40 },
    });
    const tableChunks = result.chunks.filter((c) => c.extractionSource === "vision_extracted");
    expect(tableChunks.length).toBeGreaterThan(1);
    const first = tableChunks[0];
    const later = tableChunks.slice(1);
    expect(first?.sourceExcerpt).toContain("| H1 | H2 |");
    expect(first?.sourceExcerpt).toMatch(/\| r1 \| v1 \|/);
    for (const chunk of later) {
      expect(chunk.sourceExcerpt).not.toContain("| H1 | H2 |");
      expect(chunk.retrievalText).toContain("| H1 | H2 |");
    }
    const bodyLines = tableChunks
      .flatMap((c) => c.sourceExcerpt.split("\n"))
      .filter((line) => line.startsWith("| r"));
    expect(bodyLines).toEqual(rows);
  });

  it("inherited header row packing repeats header in later retrievalText only", async () => {
    const vision = vi.fn(async (input) => {
      if (input.pageNumber === 1) {
        return { markdown: `| H1 | H2 |\n| --- | --- |\n| a | b |` };
      }
      return { markdown: `| c | d |\n| e | f |\n| g | h |` };
    });
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        ["a", "b"],
        ["x", "y"],
        ["p", "q"],
      ]),
      nativeTablePage([
        ["c", "d"],
        ["e", "f"],
        ["g", "h"],
        ["i", "j"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "inherited-rows.pdf",
      bytes,
      format: "pdf",
      vision,
      chunking: { targetTokens: 8, maxTokens: 30 },
    });
    const page2 = result.chunks.filter(
      (c) => c.location.kind === "pdf" && c.location.pageStart === 2 && c.extractionSource === "vision_extracted",
    );
    expect(page2.length).toBeGreaterThan(1);
    expect(page2[0]?.retrievalText).toContain("| H1 | H2 |");
    for (const chunk of page2.slice(1)) {
      expect(chunk.sourceExcerpt).not.toContain("H1");
      expect(chunk.retrievalText).toContain("| H1 | H2 |");
    }
  });

  it("oversized table row hard-splits without column header on fragments", async () => {
    const longCell = "x".repeat(220);
    const vision = visionReturning(`| H1 | H2 |\n| --- | --- |\n| ${longCell} | short |`);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        [longCell, "short"],
        ["a", "b"],
        ["c", "d"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "fat-row.pdf",
      bytes,
      format: "pdf",
      vision,
      chunking: { targetTokens: 600, maxTokens: 50 },
    });
    const rowChunks = result.chunks.filter(
      (c) => c.extractionSource === "vision_extracted" && c.sourceExcerpt.includes("x"),
    );
    expect(rowChunks.length).toBeGreaterThan(1);
    const restored = rowChunks.map((c) => c.sourceExcerpt).join("");
    expect(restored).toContain(longCell);
    for (const chunk of rowChunks) {
      expect(chunk.retrievalText).not.toContain("| H1 | H2 |");
      expect(chunk.sourceExcerpt).not.toContain("| --- | --- |");
    }
  });

  it("many prose pages stay single-page locations without silent truncation", async () => {
    const pages = Array.from({ length: 12 }, (_, i) =>
      prosePage(`Page ${i + 1} ${"word ".repeat(40)}`),
    );
    const bytes = buildMinimalPdf(pages);
    const result = await extractAndChunk({
      filename: "many.pdf",
      bytes,
      format: "pdf",
      vision: visionReturning(""),
    });
    expect(result.pageCount).toBe(12);
    const joined = result.chunks.map((c) => c.sourceExcerpt).join("\n");
    for (let i = 1; i <= 12; i++) {
      expect(joined).toContain(`Page ${i}`);
    }
    for (const chunk of result.chunks) {
      if (chunk.location.kind === "pdf") {
        expect(chunk.location.pageStart).toBe(chunk.location.pageEnd);
      }
      SourceLocationSchema.parse(chunk.location);
    }
  });

  it("NO_TABLE on a false table page keeps native verbatim text and clears the inherited header", async () => {
    const vision = vi.fn(async (input) => {
      if (input.pageNumber === 1) {
        return { markdown: `| H1 | H2 |\n| --- | --- |\n| a | b |` };
      }
      if (input.pageNumber === 2) {
        return { markdown: "NO_TABLE" };
      }
      return { markdown: `| c | d |\n| e | f |` };
    });
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["H1", "H2"],
        ["a", "b"],
        ["c", "d"],
        ["e", "f"],
      ]),
      mixedNativeTablePage(
        "Table caption",
        [
          ["The", "buyer", "shall"],
          ["pay", "within", "thirty"],
          ["days", "after", "invoice"],
          ["and", "keep", "records"],
        ],
        "Notes below the grid",
      ),
      nativeTablePage([
        ["c", "d"],
        ["e", "f"],
        ["g", "h"],
        ["i", "j"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "no-table.pdf",
      bytes,
      format: "pdf",
      vision,
    });

    expect(vision).toHaveBeenCalledTimes(3);
    expect(vi.mocked(vision).mock.calls[1]?.[0].reason).toBe("table_structure");
    expect(vi.mocked(vision).mock.calls[1]?.[0].inheritedHeaderCells).toEqual(["H1", "H2"]);
    expect(vi.mocked(vision).mock.calls[2]?.[0].pageNumber).toBe(3);
    expect(vi.mocked(vision).mock.calls[2]?.[0].inheritedHeaderCells).toBeNull();

    const page2 = result.chunks.filter(
      (chunk) => chunk.location.kind === "pdf" && chunk.location.pageStart === 2,
    );
    expect(page2.length).toBeGreaterThan(0);
    const page2Text = page2.map((chunk) => chunk.sourceExcerpt).join("\n");
    expect(page2Text).toContain("Table caption");
    expect(page2Text).toContain("buyer");
    expect(page2Text).toContain("invoice");
    expect(page2Text).toContain("records");
    expect(page2Text).toContain("Notes below the grid");
    expect(page2Text.match(/Table caption/g)).toEqual(["Table caption"]);
    expect(page2Text.match(/Notes below the grid/g)).toEqual(["Notes below the grid"]);
    expect(page2Text).not.toContain("NO_TABLE");
    for (const chunk of page2) {
      expect(chunk.extractionSource).toBe("verbatim");
      expect(chunk.highlightable).toBe(true);
    }

    const page3 = result.chunks.filter(
      (chunk) => chunk.location.kind === "pdf" && chunk.location.pageStart === 3,
    );
    expect(page3.length).toBeGreaterThan(0);
    for (const chunk of page3) {
      expect(chunk.extractionSource).toBe("verbatim");
      expect(chunk.highlightable).toBe(true);
      expect(chunk.retrievalText).not.toContain("| H1 | H2 |");
      expect(chunk.sourceExcerpt).not.toContain("H1");
    }
  });

  it("table_structure vision prose falls back to native verbatim text", async () => {
    const visionProse =
      "This page is multi-column contract prose.\n\nThe signature block is not a table.";
    const vision = visionReturning(visionProse);
    const bytes = buildMinimalPdf([
      nativeTablePage([
        ["Party", "Duty"],
        ["Buyer", "Pay the fee"],
        ["Seller", "Deliver goods"],
        ["Counsel", "Keep records"],
      ]),
    ]);
    const result = await extractAndChunk({
      filename: "false-table.pdf",
      bytes,
      format: "pdf",
      vision,
    });

    expect(vi.mocked(vision).mock.calls[0]?.[0].reason).toBe("table_structure");
    expect(result.chunks.length).toBeGreaterThan(0);
    const joined = result.chunks.map((chunk) => chunk.sourceExcerpt).join("\n");
    expect(joined).toContain("Party");
    expect(joined).toContain("Duty");
    expect(joined).toContain("Pay the fee");
    expect(joined).toContain("Keep records");
    expect(joined).not.toContain("signature block");
    expect(joined).not.toContain("contract prose");
    for (const chunk of result.chunks) {
      expect(chunk.extractionSource).toBe("verbatim");
      expect(chunk.highlightable).toBe(true);
    }
  });
});

describe("buildVisionPagePrompt", () => {
  it("gives sparse image pages a prose transcription prompt", () => {
    const prompt = buildVisionPagePrompt({
      pageNumber: 4,
      reason: "sparse_image",
      inheritedHeaderCells: ["H1", "H2"],
    });
    expect(prompt).toBe(
      "Transcribe all visible text and tables on page 4 as clean GitHub-flavored Markdown. Preserve headings, paragraphs, and Markdown pipe tables where present. Omit code fences and commentary.",
    );
  });

  it("gives table pages row instructions and a NO_TABLE escape hatch", () => {
    const prompt = buildVisionPagePrompt({
      pageNumber: 2,
      reason: "table_structure",
      inheritedHeaderCells: ["Fee", "Tier"],
    });
    expect(prompt).toBe(
      [
        "Return GitHub-flavored markdown for page 2 (table_structure).",
        "If this page contains a table, return only Markdown table rows. Include a header and separator for a header visible on this page. If this page contains multi-column prose or layout text with no table, reply with exactly NO_TABLE. Omit code fences and commentary.",
        "If no header is visible on this page, return only body rows in this column order: Fee | Tier",
      ].join("\n"),
    );
    expect(prompt).not.toContain("Transcribe all visible text");

    const withoutHeader = buildVisionPagePrompt({
      pageNumber: 2,
      reason: "table_structure",
      inheritedHeaderCells: null,
    });
    expect(withoutHeader).toContain("No inherited header.");
    expect(withoutHeader).not.toBe(
      buildVisionPagePrompt({
        pageNumber: 2,
        reason: "sparse_image",
        inheritedHeaderCells: null,
      }),
    );
  });
});
