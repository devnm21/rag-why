import type { CitationSnapshot } from "@rag/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MessageMarkdown } from "./MessageMarkdown";
import { ChatThread } from "./ChatThread";
import type { ChatTurnView } from "../../lib/chat/turnView";

function citation(marker: number, overrides: Partial<CitationSnapshot> = {}): CitationSnapshot {
  return {
    sourceDeleted: false,
    marker,
    documentId: "00000000-0000-4000-8000-00000000000a",
    versionId: "00000000-0000-4000-8000-000000000011",
    versionNumber: 2,
    filename: "report.pdf",
    title: "Report",
    location: { kind: "pdf", pageStart: 14, pageEnd: 14 },
    extractionSource: "verbatim",
    verbatimQuote: "The total is due",
    ...overrides,
  } as CitationSnapshot;
}

function renderMarkdown(content: string, citations: readonly CitationSnapshot[] = [citation(1)]): string {
  return renderToStaticMarkup(
    createElement(MessageMarkdown, {
      content,
      citations,
      onCitationClick: vi.fn(),
    }),
  );
}

describe("MessageMarkdown", () => {
  it("renders a pill for an eligible marker with filename, version, and location in its name", () => {
    const html = renderMarkdown("The amount is due [1].");
    expect(html).toContain("<button");
    expect(html).toContain("Source 1: report.pdf, version 2, p. 14");
    expect(html).toContain("[1]");
  });

  it("does not render a pill for a marker inside a link label", () => {
    const html = renderMarkdown("See [[1]](https://example.test) for details.");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a");
    expect(html).toContain("[1]");
  });

  it("renders a pill for a marker in a table cell inside a scroll region", () => {
    const html = renderMarkdown("| Item | Amount |\n| --- | --- |\n| Fee | 10 [1] |");
    expect(html).toContain("<button");
    expect(html).toContain("tabular");
    expect(html).toContain("chat-table-scroll");
    expect(html).toContain('aria-label="Table. Scroll horizontally with the keyboard."');
  });

  it("does not render pills inside fenced code or inline code", () => {
    expect(renderMarkdown("```\n[1]\n```")).not.toContain("<button");
    expect(renderMarkdown("Literal `[1]` code.")).not.toContain("<button");
  });

  it("renders no anchor for links and no raw HTML", () => {
    const html = renderMarkdown("A [linked phrase](https://example.test) and <script>x</script>.");
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<script>x</script>");
  });

  it("renders a deleted citation pill that opens the tombstone, with no quote", () => {
    const deleted = citation(1, {
      sourceDeleted: true,
      verbatimQuote: undefined,
    } as Partial<CitationSnapshot>);
    const html = renderMarkdown("Gone [1].", [deleted]);
    expect(html).toContain("<button");
    expect(html).toContain("Source deleted");
    expect(html).not.toContain("The total is due");
  });
});

describe("ChatThread trust states", () => {
  const baseProps = {
    storedScopeFor: () => null,
    readyDocumentIds: [] as readonly string[],
    composerSelectionIds: [] as readonly string[],
    onCitationClick: vi.fn(),
    onInspectBoth: vi.fn(),
    onRetry: vi.fn(),
    onCheckAgain: vi.fn(),
  };

  function renderThread(turn: ChatTurnView): string {
    return renderToStaticMarkup(createElement(ChatThread, { ...baseProps, turns: [turn] }));
  }

  it("abstained answers render saved content with zero pills", () => {
    const turn: ChatTurnView = {
      clientTurnKey: "k1",
      question: "Unsupported?",
      phase: "saved",
      stage: null,
      attemptId: "a1",
      answer: {
        content: "I couldn't find enough evidence in the selected documents to answer this.",
        answerStatus: "abstained",
        citations: [],
      },
    };
    const html = renderThread(turn);
    expect(html).toContain("Not enough evidence");
    expect(html).toContain("find enough evidence");
    expect(html).not.toContain("<button");
  });

  it("interrupted turns show Answer interrupted and Retry question", () => {
    const turn: ChatTurnView = {
      clientTurnKey: "k1",
      question: "Q?",
      phase: "interrupted",
      stage: null,
      attemptId: "a1",
      answer: null,
    };
    const html = renderThread(turn);
    expect(html).toContain("Answer interrupted");
    expect(html).toContain("Retry question");
  });

  it("couldnt-check turns show the exact heading and Check again action", () => {
    const turn: ChatTurnView = {
      clientTurnKey: "k1",
      question: "Q?",
      phase: "couldnt-check",
      stage: null,
      attemptId: "a1",
      answer: null,
    };
    const html = renderThread(turn);
    expect(html).toContain("Couldn&#x27;t check the answer");
    expect(html).toContain("Check again");
  });

  it("conflict turns without a canonical pair do not offer Inspect both", () => {
    const turn: ChatTurnView = {
      clientTurnKey: "k1",
      question: "Q?",
      phase: "saved",
      stage: null,
      attemptId: "a1",
      answer: {
        content: "Terms differ [1] [2].",
        answerStatus: "conflict_flagged",
        citations: [citation(1), citation(2)],
      },
    };
    const html = renderThread(turn);
    expect(html).toContain("Conflicting sources");
    expect(html).not.toContain("Inspect both");
  });
});
