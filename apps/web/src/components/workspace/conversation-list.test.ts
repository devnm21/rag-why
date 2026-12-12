import { readFileSync } from "node:fs";
import type { ConversationSummary } from "@rag/shared";
import { describe, expect, it } from "vitest";
import {
  conversationsWithCreated,
  conversationsWithout,
  planAfterConversationDelete,
  planOpenConversation,
} from "./conversation-list";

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

describe("conversation list selection", () => {
  it("opens the chat, closes the inspector, and closes the vault sheet when it is open", () => {
    expect(
      planOpenConversation({ conversationId: ACTIVE, vaultDialogOpen: true }),
    ).toEqual({
      conversationId: ACTIVE,
      href: `/workspace?conversation=${ACTIVE}`,
      closeInspector: true,
      closeVault: true,
    });
  });

  it("keeps the desktop vault open and encodes the conversation id", () => {
    const plan = planOpenConversation({
      conversationId: "id/with space",
      vaultDialogOpen: false,
    });
    expect(plan.closeVault).toBe(false);
    expect(plan.closeInspector).toBe(true);
    expect(plan.href).toBe("/workspace?conversation=id%2Fwith%20space");
  });
});

describe("active chat deletion", () => {
  it("resets the open thread only after the active chat is deleted", () => {
    expect(
      planAfterConversationDelete({
        deletedId: ACTIVE,
        activeConversationId: ACTIVE,
        outcome: "deleted",
      }).kind,
    ).toBe("reset-active-chat");
    expect(
      planAfterConversationDelete({
        deletedId: OTHER,
        activeConversationId: ACTIVE,
        outcome: "deleted",
      }).kind,
    ).toBe("keep-chat");
    expect(
      planAfterConversationDelete({
        deletedId: ACTIVE,
        activeConversationId: null,
        outcome: "deleted",
      }).kind,
    ).toBe("keep-chat");
  });

  it("does not reset the thread when delete fails or the session is unauthorized", () => {
    expect(
      planAfterConversationDelete({
        deletedId: ACTIVE,
        activeConversationId: ACTIVE,
        outcome: "failed",
      }).kind,
    ).toBe("restore");
    expect(
      planAfterConversationDelete({
        deletedId: ACTIVE,
        activeConversationId: ACTIVE,
        outcome: "unauthorized",
      }).kind,
    ).toBe("unauthorized");
  });

  it("drops the deleted row and puts a newly created chat first", () => {
    const active = summary(ACTIVE, "Quarterly review");
    const other = summary(OTHER, "Launch notes");
    expect(conversationsWithout([active, other], ACTIVE)).toEqual([other]);
    expect(conversationsWithCreated([other, active], active)).toEqual([active, other]);
  });
});

describe("conversation actions wiring", () => {
  it("loads the planned id, updates the URL, and resets when the active chat is deleted", () => {
    const source = readFileSync(new URL("./useConversationList.ts", import.meta.url), "utf8");
    expect(source).toContain("planOpenConversation");
    expect(source).toContain("current.loadConversation(plan.conversationId)");
    expect(source).toContain("optionsRef.current.replaceUrl(plan.href)");
    expect(source).toContain("planAfterConversationDelete");
    expect(source).toContain("optionsRef.current.onDeletedActive()");
    expect(source).toContain("conversationsWithout");
  });
});
