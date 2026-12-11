import { loadImage } from "@napi-rs/canvas";
import { describe, expect, it, vi } from "vitest";
import { SourceLocationSchema } from "@rag/shared";
import { extractAndChunk } from "./extract-and-chunk.js";
import { ExtractionFailedError } from "./errors.js";
import type { VisionExtractor } from "./types.js";
import {
  buildMinimalPdf,
  nativeTablePage,
  prosePage,
  sparseImagePage,
} from "./pdf/test-fixture-writer.js";

function visionReturning(markdown: string): VisionExtractor {
  return vi.fn(async () => ({ markdown }));
}

async function pngHasNonWhitePixels(png: Uint8Array): Promise<boolean> {
  const image = await loadImage(png);
  const { createCanvas } = await import("@napi-rs/canvas");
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

  it("adjacent pages: inherited header appears once in page 2 retrievalText but not excerpt", async () => {
    const page1 = `| H1 | H2 |\n| --- | --- |\n| a | b |`;
    const page2 = `| a2 | b2 |`;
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
});