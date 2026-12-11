import type { CitationSnapshot } from "@rag/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SourceInspector } from "./SourceInspector";

type MockPdfViewerProps = {
  url: string;
  versionId: string;
  citedPage: number;
  citedPageEnd: number;
  verbatimQuote: string;
  extractionSource: "verbatim" | "vision_extracted";
  onExactSourceMissing?: ((versionId: string) => void) | undefined;
};

vi.mock("next/dynamic", async () => {
  const { createElement: mockCreateElement } = await import("react");
  return {
    default: (_loader: unknown, _options: unknown) => {
      return function MockPdfViewer(props: MockPdfViewerProps) {
        return mockCreateElement("div", {
          "data-pdf-url": props.url,
          "data-pdf-version-id": props.versionId,
          "data-pdf-cited-page": props.citedPage,
          "data-pdf-cited-page-end": props.citedPageEnd,
          "data-pdf-quote": props.verbatimQuote,
        });
      };
    },
  };
});

const DOCUMENT_ID = "00000000-0000-4000-8000-00000000000a";
const VERSION_ID = "00000000-0000-4000-8000-000000000011";
const FILE_URL = `/api/documents/${DOCUMENT_ID}/versions/${VERSION_ID}/file`;

function citation(marker: number, page: number, verbatimQuote: string): CitationSnapshot {
  return {
    sourceDeleted: false,
    marker,
    documentId: DOCUMENT_ID,
    versionId: VERSION_ID,
    versionNumber: 2,
    filename: "report.pdf",
    title: "Report",
    location: { kind: "pdf", pageStart: page, pageEnd: page },
    extractionSource: "verbatim",
    verbatimQuote,
  };
}

const first = citation(1, 4, "Quote on page four");
const second = citation(2, 9, "Quote on page nine");

function renderPair(selectedMarker: number | undefined): string {
  return renderToStaticMarkup(
    createElement(SourceInspector, {
      source: { citation: first },
      opposingSource: { citation: second },
      selectedMarker,
      onSelectSource: vi.fn(),
    }),
  );
}

function cardChunks(html: string): string[] {
  return html.split("<article").slice(1);
}

function headerHtml(html: string): string {
  return html.split('<div class="inspector-cards">')[0] ?? "";
}

describe("SourceInspector same-version pair", () => {
  it("renders both location cards when the citations share a versionId", () => {
    const html = renderPair(1);
    expect(cardChunks(html)).toHaveLength(2);
    expect(cardChunks(html)[0]).toContain("p. 4");
    expect(cardChunks(html)[1]).toContain("p. 9");
    expect(cardChunks(html)[0]).toContain("Quote on page four");
    expect(cardChunks(html)[1]).toContain("Quote on page nine");
  });

  it("selecting the second marker marks that card current and previews page 9", () => {
    const html = renderPair(2);
    const cards = cardChunks(html);
    expect(cards[1]).toContain("inspector-card--selected");
    expect(cards[1]).toContain('aria-current="true"');
    expect(cards[1]).toContain('aria-pressed="true"');
    expect(cards[0]).not.toContain("inspector-card--selected");
    expect(cards[0]).toContain('aria-pressed="false"');
    expect(headerHtml(html)).toContain("p. 9");
    expect(headerHtml(html)).not.toContain("p. 4");
    expect(html).toContain('data-pdf-cited-page="9"');
    expect(html).toContain('data-pdf-cited-page-end="9"');
    expect(html).toContain('data-pdf-quote="Quote on page nine"');
  });

  it("selecting the first marker previews page 4", () => {
    const html = renderPair(1);
    const cards = cardChunks(html);
    expect(cards[0]).toContain("inspector-card--selected");
    expect(cards[0]).toContain('aria-current="true"');
    expect(cards[0]).toContain('aria-pressed="true"');
    expect(headerHtml(html)).toContain("p. 4");
    expect(html).toContain('data-pdf-cited-page="4"');
    expect(html).toContain('data-pdf-quote="Quote on page four"');
  });

  it("keeps the shared version file identity while preview targets differ by page and quote", () => {
    const firstHtml = renderPair(1);
    const secondHtml = renderPair(2);
    for (const html of [firstHtml, secondHtml]) {
      expect(html).toContain(`data-pdf-url="${FILE_URL}"`);
      expect(html).toContain(`data-pdf-version-id="${VERSION_ID}"`);
    }
    expect(firstHtml).toContain('data-pdf-cited-page="4"');
    expect(secondHtml).toContain('data-pdf-cited-page="9"');
    expect(firstHtml).not.toContain('data-pdf-cited-page="9"');
    expect(secondHtml).not.toContain('data-pdf-cited-page="4"');
    expect(firstHtml).toContain('data-pdf-quote="Quote on page four"');
    expect(secondHtml).toContain('data-pdf-quote="Quote on page nine"');
  });

  it("shows both cards without a viewer until a citation is selected", () => {
    const html = renderPair(undefined);
    expect(cardChunks(html)).toHaveLength(2);
    expect(html).not.toContain("data-pdf-cited-page");
    expect(html).not.toContain('aria-pressed="true"');
  });
});
