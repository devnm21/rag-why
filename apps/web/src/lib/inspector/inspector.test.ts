import type { CitationSnapshot, SourceLocation } from "@rag/shared";
import { describe, expect, it } from "vitest";
import {
  exactVersionFileUrl,
  formatSourceLocation,
  formatVersionLabel,
  openSourceUrl,
} from "./location";
import {
  getCitationHighlightBounds,
  matchQuoteInTextLayer,
  normalizeForMatch,
  type TextLayerItem,
} from "./match";
import {
  classifyPdfLoadError,
  completeLoad,
  deriveInspectorView,
  initialLoadState,
  startLoad,
} from "./state";

type ActiveCitation = Extract<CitationSnapshot, { sourceDeleted: false }>;

const baseCitation: ActiveCitation = {
  sourceDeleted: false,
  marker: 1,
  documentId: "11111111-1111-4111-8111-111111111111",
  versionId: "22222222-2222-4222-8222-222222222222",
  versionNumber: 2,
  filename: "report.pdf",
  title: "Report",
  location: { kind: "pdf", pageStart: 14, pageEnd: 14 },
  extractionSource: "verbatim",
  verbatimQuote: "The total is due",
};

function active(overrides: Partial<ActiveCitation>): ActiveCitation {
  return { ...baseCitation, ...overrides };
}

function itemAt(str: string, x: number, width: number): TextLayerItem {
  return { str, transform: [1, 0, 0, 1, x, 100], width, height: 10 };
}

const pageItems: TextLayerItem[] = [
  itemAt("The ", 0, 30),
  itemAt("total ", 30, 30),
  itemAt("is ", 60, 15),
  itemAt("due", 75, 25),
];

describe("formatSourceLocation", () => {
  it("formats pdf single page and range", () => {
    expect(formatSourceLocation({ kind: "pdf", pageStart: 14, pageEnd: 14 })).toBe("p. 14");
    expect(formatSourceLocation({ kind: "pdf", pageStart: 6, pageEnd: 7 })).toBe("pp. 6–7");
  });

  it("formats markdown with and without heading, single and range lines", () => {
    const withHeading: SourceLocation = {
      kind: "markdown",
      lineStart: 112,
      lineEnd: 118,
      heading: "Termination",
    };
    expect(formatSourceLocation(withHeading)).toBe("Termination · lines 112–118");
    expect(
      formatSourceLocation({ kind: "markdown", lineStart: 112, lineEnd: 112, heading: "Scope" }),
    ).toBe("Scope · line 112");
    expect(formatSourceLocation({ kind: "markdown", lineStart: 112, lineEnd: 118 })).toBe(
      "lines 112–118",
    );
    expect(formatSourceLocation({ kind: "markdown", lineStart: 112, lineEnd: 112 })).toBe("line 112");
  });

  it("formats text lines and csv rows, single and range", () => {
    expect(formatSourceLocation({ kind: "text", lineStart: 112, lineEnd: 118 })).toBe(
      "lines 112–118",
    );
    expect(formatSourceLocation({ kind: "text", lineStart: 112, lineEnd: 112 })).toBe("line 112");
    expect(formatSourceLocation({ kind: "csv", rowStart: 128, rowEnd: 128 })).toBe("row 128");
    expect(formatSourceLocation({ kind: "csv", rowStart: 3, rowEnd: 5 })).toBe("rows 3–5");
  });
});

describe("formatVersionLabel", () => {
  it("shows currency when supplied, vN only when blank or omitted", () => {
    expect(formatVersionLabel(2, "Active")).toBe("v2 Active");
    expect(formatVersionLabel(1, "superseded")).toBe("v1 superseded");
    expect(formatVersionLabel(2, "   ")).toBe("v2");
    expect(formatVersionLabel(2)).toBe("v2");
    expect(formatVersionLabel(2, "")).toBe("v2");
  });
});

describe("deriveInspectorView", () => {
  it("deleted source shows identity and location only", () => {
    const deleted: CitationSnapshot = {
      sourceDeleted: true,
      marker: 1,
      documentId: baseCitation.documentId,
      versionId: baseCitation.versionId,
      versionNumber: 2,
      filename: "report.pdf",
      title: "Report",
      location: { kind: "pdf", pageStart: 14, pageEnd: 14 },
      extractionSource: "verbatim",
    };
    const view = deriveInspectorView(deleted, { currencyLabel: "Active" });
    expect(view.filename).toBe("report.pdf");
    expect(view.versionLabel).toBe("v2 Active");
    expect(view.locationLabel).toBe("p. 14");
    expect(view.showDeleted).toBe(true);
    expect(view.showExcerpt).toBe(false);
    expect(view.showOpenSource).toBe(false);
    expect(view.showViewer).toBe(false);
    expect(view.excerptLabel).toBeNull();
  });

  it("labels verbatim and vision excerpts, viewer only for pdf", () => {
    const verbatim = deriveInspectorView(active({}));
    expect(verbatim.excerptLabel).toBe("Verbatim excerpt");
    expect(verbatim.showViewer).toBe(true);

    const vision = deriveInspectorView(active({ extractionSource: "vision_extracted" }));
    expect(vision.excerptLabel).toBe("Extracted text");

    const markdown = deriveInspectorView(
      active({ location: { kind: "markdown", lineStart: 1, lineEnd: 2 } }),
    );
    expect(markdown.showExcerpt).toBe(true);
    expect(markdown.showOpenSource).toBe(true);
    expect(markdown.showViewer).toBe(false);
  });
});

describe("matchQuoteInTextLayer", () => {
  it("returns each fully covered item's own box for a unique match", () => {
    const bounds = matchQuoteInTextLayer("total is", pageItems);
    expect(bounds).toEqual([
      { itemIndex: 1, x: 30, y: 90, width: 30, height: 10 },
      { itemIndex: 2, x: 60, y: 90, width: 15, height: 10 },
    ]);
  });

  it("does not slice a partial item and skips a match that covers no full item", () => {
    const bounds = matchQuoteInTextLayer("otal i", pageItems);
    expect(bounds).toEqual([]);
    const missingGeometry: TextLayerItem[] = [{ str: "total is" }];
    expect(matchQuoteInTextLayer("total is", missingGeometry)).toEqual([]);
  });

  it("places an rtl item box to the left of its origin", () => {
    const rtl: TextLayerItem[] = [
      { str: "total", transform: [1, 0, 0, 1, 80, 100], width: 30, height: 10, dir: "rtl" },
    ];
    expect(matchQuoteInTextLayer("total", rtl)).toEqual([
      { itemIndex: 0, x: 50, y: 90, width: 30, height: 10 },
    ]);
  });

  it("returns none for a second occurrence", () => {
    const doubled = [...pageItems, ...pageItems.map((i) => ({ ...i }))];
    expect(matchQuoteInTextLayer("total is", doubled)).toEqual([]);
  });

  it("returns none for a one-character mismatch", () => {
    expect(matchQuoteInTextLayer("total ix", pageItems)).toEqual([]);
  });

  it("returns none for vision-extracted text even when the words match", () => {
    expect(matchQuoteInTextLayer("total is", pageItems, { extractionSource: "vision_extracted" })).toEqual(
      [],
    );
    expect(
      getCitationHighlightBounds(
        {
          location: { kind: "pdf", pageStart: 6, pageEnd: 6 },
          extractionSource: "vision_extracted",
          verbatimQuote: "total is",
        },
        pageItems,
      ),
    ).toEqual([]);
  });

  it("still matches once across whitespace and newline differences", () => {
    expect(normalizeForMatch("total\r\n   is")).toBe("total is");
    const bounds = matchQuoteInTextLayer("total\n  is", pageItems);
    expect(bounds).toHaveLength(2);
  });

  it("matches a word split across text items", () => {
    const split: TextLayerItem[] = [itemAt("tot", 0, 15), itemAt("al is", 15, 30)];
    const bounds = matchQuoteInTextLayer("total is", split);
    expect(bounds.map((b) => b.itemIndex)).toEqual([0, 1]);
  });

  it("returns no highlight for non-pdf citations", () => {
    expect(
      getCitationHighlightBounds(
        {
          location: { kind: "text", lineStart: 1, lineEnd: 1 },
          extractionSource: "verbatim",
          verbatimQuote: "total is",
        },
        pageItems,
      ),
    ).toEqual([]);
  });
});

describe("pdf load state and error classification", () => {
  it("stale completion does not clobber a newer request", () => {
    const v1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const v2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const first = startLoad(initialLoadState, v1);
    const second = startLoad(first, v2);
    const afterStale = completeLoad(second, v1, first.generation, "ready");
    expect(afterStale).toBe(second);
    expect(afterStale.status).toBe("loading");
    expect(afterStale.versionId).toBe(v2);

    const done = completeLoad(second, v2, second.generation, "ready");
    expect(done.status).toBe("ready");
  });

  it("404 maps to exact-source missing and clears quote visibility", () => {
    expect(classifyPdfLoadError({ status: 404 })).toBe("exact-missing");
    const view = deriveInspectorView(active({}), { missingVersionId: baseCitation.versionId });
    expect(view.showExactSourceMissing).toBe(true);
    expect(view.showDeleted).toBe(false);
    expect(view.showExcerpt).toBe(false);
    expect(view.showOpenSource).toBe(false);
    expect(view.showViewer).toBe(false);
  });

  it("a 404 for a previous version does not affect the newly selected source", () => {
    const view = deriveInspectorView(active({}), {
      missingVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    expect(view.showExactSourceMissing).toBe(false);
    expect(view.showExcerpt).toBe(true);
    expect(view.showViewer).toBe(true);
  });

  it("pdfjs MissingPDFException (name set, no status) maps to exact-source missing", () => {
    // pdfjs-dist 4.10.38 `createResponseStatusError` maps HTTP 404 to
    // `new MissingPDFException('Missing PDF "<url>".')`: BaseException sets
    // `name` and there is no `status` property. Reproduce that construction
    // shape (a real Error whose name comes from the constructor path).
    const missing = new Error('Missing PDF "/api/documents/d/versions/v/file".');
    missing.name = "MissingPDFException";
    expect("status" in missing).toBe(false);
    expect(classifyPdfLoadError(missing)).toBe("exact-missing");
  });

  it("other failures map to preview unavailable, keep the quote, and are not deletion", () => {
    expect(classifyPdfLoadError(new Error("network down"))).toBe("preview-unavailable");
    expect(classifyPdfLoadError({ status: 500 })).toBe("preview-unavailable");
    // Non-404 pdf.js failures are UnexpectedResponseException: name differs
    // and status is not 404, so the quote must stay available.
    const unexpected = new Error('Unexpected server response (500) while retrieving PDF "/file".');
    unexpected.name = "UnexpectedResponseException";
    Object.assign(unexpected, { status: 500 });
    expect(classifyPdfLoadError(unexpected)).toBe("preview-unavailable");
    // The message text alone is not the discriminator; the name is.
    expect(classifyPdfLoadError(new Error('Missing PDF "/file".'))).toBe("preview-unavailable");
    expect(classifyPdfLoadError(undefined)).toBe("preview-unavailable");
    const view = deriveInspectorView(active({}));
    expect(view.showDeleted).toBe(false);
    expect(view.showExcerpt).toBe(true);
  });
});

describe("file URLs", () => {
  it("builds the exact-version path with encoding", () => {
    expect(exactVersionFileUrl("doc id/1", "ver sion")).toBe(
      "/api/documents/doc%20id%2F1/versions/ver%20sion/file",
    );
    expect(exactVersionFileUrl(baseCitation.documentId, baseCitation.versionId)).toBe(
      "/api/documents/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/file",
    );
  });

  it("pdf open URL has only the cited page hash; other kinds have no hash", () => {
    const pdf = openSourceUrl(baseCitation.documentId, baseCitation.versionId, {
      kind: "pdf",
      pageStart: 14,
      pageEnd: 16,
    });
    expect(pdf.endsWith("/file#page=14")).toBe(true);
    expect(pdf).toContain(exactVersionFileUrl(baseCitation.documentId, baseCitation.versionId));

    const markdown = openSourceUrl(baseCitation.documentId, baseCitation.versionId, {
      kind: "markdown",
      lineStart: 3,
      lineEnd: 9,
    });
    expect(markdown).toBe(exactVersionFileUrl(baseCitation.documentId, baseCitation.versionId));
    expect(markdown).not.toContain("#");
  });
});
