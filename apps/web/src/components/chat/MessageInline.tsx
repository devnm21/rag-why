"use client";

import type { CitationSnapshot } from "@rag/shared";
import React, { type ReactNode } from "react";
import { formatSourceLocation } from "../../lib/inspector/location";
import { eligibleMarkerSpans, type EligibleMarkerSpan } from "../../lib/chat/markers";

export type CitationClickHandler = (
  citation: CitationSnapshot,
  invoker: HTMLElement,
) => void;

export type CitationMap = ReadonlyMap<number, CitationSnapshot>;

function citationAccessibleName(citation: CitationSnapshot): string {
  const location = formatSourceLocation(citation.location);
  const base = `Source ${citation.marker}: ${citation.filename}, version ${citation.versionNumber}, ${location}`;
  return citation.sourceDeleted ? `${base}. Source deleted` : base;
}

type KeyCounter = { value: number };
function nextKey(counter: KeyCounter): string {
  counter.value += 1;
  return `k${counter.value}`;
}

function findClosingBracket(text: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function findClosingParen(text: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

export function renderInline(
  text: string,
  baseOffset: number,
  eligibleByStart: ReadonlyMap<number, EligibleMarkerSpan>,
  citations: CitationMap,
  onCitationClick: CitationClickHandler,
  counter: KeyCounter,
  allowPills: boolean,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer !== "") {
      nodes.push(buffer);
      buffer = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";

    // Escaped punctuation renders literally and never becomes a pill.
    if (
      ch === "\\" &&
      i + 1 < text.length &&
      "[\\]`*_".includes(text[i + 1] ?? "")
    ) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code: literal text, markers inside are not pills.
    if (ch === "`") {
      const closing = text.indexOf("`", i + 1);
      if (closing !== -1) {
        flush();
        nodes.push(<code key={nextKey(counter)}>{text.slice(i + 1, closing)}</code>);
        i = closing + 1;
        continue;
      }
      buffer += ch;
      i += 1;
      continue;
    }

    // Image: no image element; alt text renders as plain text, no pills.
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findClosingBracket(text, i + 2);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 2);
        if (closeParen !== -1) {
          flush();
          nodes.push(text.slice(i + 2, closeBracket));
          i = closeParen + 1;
          continue;
        }
      }
      buffer += ch;
      i += 1;
      continue;
    }

    if (ch === "[") {
      const span = allowPills ? eligibleByStart.get(baseOffset + i) : undefined;
      if (span) {
        const citation = citations.get(span.marker);
        if (citation) {
          flush();
          nodes.push(
            <button
              key={nextKey(counter)}
              type="button"
              className="chat-citation-pill"
              aria-label={citationAccessibleName(citation)}
              onClick={(event) => onCitationClick(citation, event.currentTarget)}
            >
              {`[${span.marker}]`}
            </button>,
          );
          i = span.end - baseOffset;
          continue;
        }
      }
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 2);
        if (closeParen !== -1) {
          // Link: label text only, no anchor, no pills inside the label.
          flush();
          nodes.push(
            ...renderInline(
              text.slice(i + 1, closeBracket),
              baseOffset + i + 1,
              eligibleByStart,
              citations,
              onCitationClick,
              counter,
              false,
            ),
          );
          i = closeParen + 1;
          continue;
        }
      }
      buffer += ch;
      i += 1;
      continue;
    }

    // Emphasis (**strong**, *em*, __strong__, _em_): recursive inline inside.
    const two = text.slice(i, i + 2);
    if (two === "**" || two === "__") {
      const closing = text.indexOf(two, i + 2);
      if (closing !== -1 && closing > i + 2) {
        flush();
        nodes.push(
          <strong key={nextKey(counter)}>
            {renderInline(
              text.slice(i + 2, closing),
              baseOffset + i + 2,
              eligibleByStart,
              citations,
              onCitationClick,
              counter,
              allowPills,
            )}
          </strong>,
        );
        i = closing + 2;
        continue;
      }
    }
    if (ch === "*" || ch === "_") {
      const closing = text.indexOf(ch, i + 1);
      if (closing !== -1 && closing > i + 1) {
        flush();
        nodes.push(
          <em key={nextKey(counter)}>
            {renderInline(
              text.slice(i + 1, closing),
              baseOffset + i + 1,
              eligibleByStart,
              citations,
              onCitationClick,
              counter,
              allowPills,
            )}
          </em>,
        );
        i = closing + 1;
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }
  flush();
  return nodes;
}

export function InlineText({
  text,
  citations,
  onCitationClick,
}: {
  text: string;
  citations: CitationMap;
  onCitationClick: CitationClickHandler;
}) {
  const eligible = eligibleMarkerSpans(text);
  const byStart = new Map(eligible.map((span) => [span.start, span]));
  const counter: KeyCounter = { value: 0 };
  return <>{renderInline(text, 0, byStart, citations, onCitationClick, counter, true)}</>;
}

