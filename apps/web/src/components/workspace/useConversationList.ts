import { assertNever, type ConversationSummary } from "@rag/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteConversation,
  isConversationUnauthorized,
  listConversations,
} from "../../lib/api/conversations";
import {
  conversationsWithCreated,
  conversationsWithout,
  planAfterConversationDelete,
  planOpenConversation,
  type ConversationDeleteOutcome,
} from "./conversation-list";

type ConversationListOptions = {
  onUnauthorized: () => void;
};

type ConversationActionsOptions = {
  activeConversationId: string | null;
  vaultDialogOpen: boolean;
  unauthorized: { current: boolean };
  loadConversation: (conversationId: string) => Promise<boolean>;
  removeConversation: (conversationId: string) => Promise<ConversationDeleteOutcome>;
  onInvalidateInspector: () => void;
  onCloseInspector: () => void;
  onCloseVault: () => void;
  onDeletedActive: () => void;
  replaceUrl: (href: string) => void;
};

export function useConversationList(options: ConversationListOptions) {
  const [conversations, setConversations] = useState<readonly ConversationSummary[]>([]);
  const [ready, setReady] = useState(false);
  const optionsRef = useRef(options);
  const requestIdRef = useRef(0);
  optionsRef.current = options;

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    try {
      const result = await listConversations();
      if (requestId !== requestIdRef.current) {
        return;
      }
      setConversations(result.conversations);
      setReady(true);
    } catch (error) {
      if (requestId !== requestIdRef.current) {
        return;
      }
      if (isConversationUnauthorized(error)) {
        optionsRef.current.onUnauthorized();
      }
      // A chat-list failure must not block documents or the open thread.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const prepend = useCallback((summary: ConversationSummary) => {
    requestIdRef.current += 1;
    setConversations((current) => conversationsWithCreated(current, summary));
    setReady(true);
  }, []);

  const removeConversation = useCallback(
    async (conversationId: string): Promise<ConversationDeleteOutcome> => {
      setConversations((current) => conversationsWithout(current, conversationId));
      try {
        await deleteConversation(conversationId);
        requestIdRef.current += 1;
        return "deleted";
      } catch (error) {
        if (isConversationUnauthorized(error)) {
          optionsRef.current.onUnauthorized();
          return "unauthorized";
        }
        void refresh();
        return "failed";
      }
    },
    [refresh],
  );

  return { conversations, ready, refresh, prepend, removeConversation };
}

export function useConversationActions(options: ConversationActionsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const openConversation = useCallback((conversationId: string) => {
    const current = optionsRef.current;
    const plan = planOpenConversation({
      conversationId,
      vaultDialogOpen: current.vaultDialogOpen,
    });
    current.onInvalidateInspector();
    if (plan.closeInspector) {
      current.onCloseInspector();
    }
    if (plan.closeVault) {
      current.onCloseVault();
    }
    void current.loadConversation(plan.conversationId).then((loaded) => {
      if (loaded && !optionsRef.current.unauthorized.current) {
        optionsRef.current.replaceUrl(plan.href);
      }
    });
  }, []);

  const deleteConversationById = useCallback((conversationId: string) => {
    const current = optionsRef.current;
    const activeConversationId = current.activeConversationId;
    void current.removeConversation(conversationId).then((outcome) => {
      const plan = planAfterConversationDelete({
        deletedId: conversationId,
        activeConversationId,
        outcome,
      });
      switch (plan.kind) {
        case "reset-active-chat":
          optionsRef.current.onDeletedActive();
          return;
        case "keep-chat":
        case "unauthorized":
        case "restore":
          return;
        default:
          return assertNever(plan);
      }
    });
  }, []);

  return { openConversation, deleteConversationById };
}
