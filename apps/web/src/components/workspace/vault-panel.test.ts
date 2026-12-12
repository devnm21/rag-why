import { readFileSync } from "node:fs";
import type { ConversationSummary } from "@rag/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecentChats } from "./RecentChats";

const ACTIVE = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";

function summary(id: string, title: string): ConversationSummary {
  return {
    id,
    title,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
}

function renderChats(
  conversations: readonly ConversationSummary[],
  ready: boolean,
  activeConversationId: string | null,
): string {
  return renderToStaticMarkup(
    createElement(RecentChats, {
      conversations,
      ready,
      activeConversationId,
      onOpenConversation: () => undefined,
      onDeleteConversation: () => undefined,
    }),
  );
}

describe("recent chats markup", () => {
  it("marks the open chat and exposes a named delete control", () => {
    const html = renderChats(
      [summary(OTHER, "Quarterly review"), summary(ACTIVE, "Launch notes")],
      true,
      ACTIVE,
    );
    expect(html).toContain("Recent chats");
    expect(html).toContain("Quarterly review");
    expect(html).toContain("Launch notes");
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('aria-label="Delete chat Launch notes"');
    expect(html).toContain('aria-label="Delete chat Quarterly review"');
    expect(html.match(/aria-current="true"/g)?.length).toBe(1);
    const activeIndex = html.indexOf('aria-current="true"');
    const launchIndex = html.indexOf("Launch notes");
    expect(activeIndex).toBeGreaterThan(-1);
    expect(launchIndex).toBeGreaterThan(activeIndex);
  });

  it("shows one quiet empty line once the list has loaded", () => {
    const html = renderChats([], true, null);
    expect(html).toContain("Recent chats");
    expect(html).toContain("No saved chats yet.");
  });

  it("stays hidden while the first load has not finished", () => {
    expect(renderChats([], false, null)).toBe("");
  });

  it("labels a blank title as New chat", () => {
    const html = renderChats([summary(ACTIVE, "   ")], true, null);
    expect(html).toContain("New chat");
    expect(html).toContain('aria-label="Delete chat New chat"');
  });
});

describe("vault document rows", () => {
  it("renders non-selectable document headers with explicit management buttons", () => {
    const panel = readFileSync(new URL("./VaultPanel.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    expect(panel).toContain('<div className="ws-doc-main">');
    expect(panel).not.toContain("onInspectDocument");
    expect(panel).not.toContain("ws-doc-row--inspected");
    expect(panel).toContain("Inspect brief");
    expect(panel).toContain("Replace");
    expect(panel).toContain("Delete");
    expect(css).not.toContain(".ws-doc-row--inspected");
  });
});
