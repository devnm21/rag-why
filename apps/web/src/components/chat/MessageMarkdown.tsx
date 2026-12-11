"use client";

import type { CitationSnapshot } from "@rag/shared";
import React, { type ReactNode } from "react";
import { formatSourceLocation } from "../../lib/inspector/location";
import { InlineText, type CitationMap } from "./MessageInline";

export type MessageMarkdownProps = {
  content: string;
  citations: readonly CitationSnapshot[];
  onCitationClick: (citation: CitationSnapshot, invoker: HTMLElement) => void;
};

function isTableSeparator(line: string): boolean {
  const cells = line.trim().replace(/^\||\|$/g, "").split("|");
  return (
    cells.length > 0 &&
    cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell))
  );
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\||\|$/g, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

const FENCE_PATTERN = /^\s*(```|~~~)/;
const HEADING_PATTERN = /^#{1,6}\s+(.*)$/;
const UNORDERED_PATTERN = /^\s*[-*+]\s+(.*)$/;
const ORDERED_PATTERN = /^\s*\d+[.)]\s+(.*)$/;

export function MessageMarkdown({ content, citations, onCitationClick }: MessageMarkdownProps) {
  const citationMap: CitationMap = new Map(citations.map((c) => [c.marker, c]));
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let keyCounter = 0;
  const blockKey = () => {
    keyCounter += 1;
    return `b${keyCounter}`;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    if (FENCE_PATTERN.test(line)) {
      const fence = line.trim().startsWith("~~~") ? "~~~" : "```";
      const collected: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(fence)) {
        collected.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={blockKey()} className="chat-code-block">
          <code>{collected.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Pipe table: header line + separator line.
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? "")
    ) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (rowLine.trim() === "" || !rowLine.includes("|")) {
          break;
        }
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push(
        <div
          key={blockKey()}
          className="chat-table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Table. Scroll horizontally with the keyboard."
        >
          <table className="chat-table tabular-nums">
            <thead>
              <tr>
                {header.map((cell, index) => (
                  <th key={index}>
                    <InlineText text={cell} citations={citationMap} onCitationClick={onCitationClick} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>
                      <InlineText text={cell} citations={citationMap} onCitationClick={onCitationClick} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = HEADING_PATTERN.exec(line);
    if (heading) {
      blocks.push(
        <p key={blockKey()}>
          <InlineText text={heading[1] ?? line} citations={citationMap} onCitationClick={onCitationClick} />
        </p>,
      );
      i += 1;
      continue;
    }

    if (UNORDERED_PATTERN.test(line) || ORDERED_PATTERN.test(line)) {
      const ordered = ORDERED_PATTERN.test(line);
      const items: string[] = [];
      while (i < lines.length) {
        const itemLine = lines[i] ?? "";
        const match = ordered
          ? ORDERED_PATTERN.exec(itemLine)
          : UNORDERED_PATTERN.exec(itemLine);
        if (!match) {
          break;
        }
        items.push(match[1] ?? "");
        i += 1;
      }
      const ListTag = ordered ? "ol" : "ul";
      blocks.push(
        <ListTag key={blockKey()} className="chat-list">
          {items.map((item, index) => (
            <li key={index}>
              <InlineText text={item} citations={citationMap} onCitationClick={onCitationClick} />
            </li>
          ))}
        </ListTag>,
      );
      continue;
    }

    const collected: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (
        current.trim() === "" ||
        FENCE_PATTERN.test(current) ||
        HEADING_PATTERN.test(current) ||
        UNORDERED_PATTERN.test(current) ||
        ORDERED_PATTERN.test(current) ||
        (current.includes("|") &&
          i + 1 < lines.length &&
          isTableSeparator(lines[i + 1] ?? ""))
      ) {
        break;
      }
      collected.push(current);
      i += 1;
    }
    blocks.push(
      <p key={blockKey()}>
        <InlineText text={collected.join("\n")} citations={citationMap} onCitationClick={onCitationClick} />
      </p>,
    );
  }

  return <div className="chat-markdown">{blocks}</div>;
}
