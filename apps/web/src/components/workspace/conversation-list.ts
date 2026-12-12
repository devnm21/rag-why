import { assertNever, type ConversationSummary } from "@rag/shared";

export type ConversationDeleteOutcome = "deleted" | "unauthorized" | "failed";

export type ConversationDeletePlan =
  | { kind: "reset-active-chat" }
  | { kind: "keep-chat" }
  | { kind: "unauthorized" }
  | { kind: "restore" };

export type ConversationOpenPlan = {
  conversationId: string;
  href: string;
  closeInspector: true;
  closeVault: boolean;
};

export function conversationWorkspaceHref(conversationId: string): string {
  return `/workspace?conversation=${encodeURIComponent(conversationId)}`;
}

export function planOpenConversation(input: {
  conversationId: string;
  vaultDialogOpen: boolean;
}): ConversationOpenPlan {
  return {
    conversationId: input.conversationId,
    href: conversationWorkspaceHref(input.conversationId),
    closeInspector: true,
    closeVault: input.vaultDialogOpen,
  };
}

export function planAfterConversationDelete(input: {
  deletedId: string;
  activeConversationId: string | null;
  outcome: ConversationDeleteOutcome;
}): ConversationDeletePlan {
  switch (input.outcome) {
    case "unauthorized":
      return { kind: "unauthorized" };
    case "failed":
      return { kind: "restore" };
    case "deleted":
      return input.activeConversationId === input.deletedId
        ? { kind: "reset-active-chat" }
        : { kind: "keep-chat" };
    default:
      return assertNever(input.outcome);
  }
}

export function conversationsWithout(
  conversations: readonly ConversationSummary[],
  conversationId: string,
): ConversationSummary[] {
  return conversations.filter((conversation) => conversation.id !== conversationId);
}

export function conversationsWithCreated(
  conversations: readonly ConversationSummary[],
  created: ConversationSummary,
): ConversationSummary[] {
  return [
    created,
    ...conversations.filter((conversation) => conversation.id !== created.id),
  ];
}
