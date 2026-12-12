import type { CitationSnapshot } from "@rag/shared";
import type { RefObject } from "react";
import { getConversation } from "../../lib/api/conversations";
import { resolveRetryScope } from "../../lib/chat/composer";
import { closeFocusTarget } from "../../lib/chat/focus";
import type { ChatTurnView } from "../../lib/chat/turnView";
import type { useConversationChat } from "../../lib/chat/useConversationChat";
import { useInspectorHistory } from "./useInspectorHistory";
import type { InspectorSelection } from "./WorkspaceInspector";

type Chat = ReturnType<typeof useConversationChat>;

type UseChatActionsDeps = {
  chat: Chat;
  readyDocumentIds: readonly string[];
  selectedDocumentIds: readonly string[];
  draft: string;
  explicitScopeIds: readonly string[];
  canSend: boolean;
  sendBusy: boolean;
  centerScrollTop: number;
  invokerRef: RefObject<HTMLElement | null>;
  centerScrollRef: RefObject<HTMLElement | null>;
  saveCenterScroll: () => void;
  openSurface: (surface: "scope", invoker: HTMLElement) => void;
  clearDeleteTarget: () => void;
  closeSurfaces: () => void;
  clearDraft: () => void;
  restoreDraft: (draft: string) => void;
  setInspector: (selection: InspectorSelection | null) => void;
  resetConversationUrl: () => void;
  inspector: InspectorSelection | null;
  draftId: string;
  invalidateInspectorRef: { current: (() => void) | null };
};

/**
 * Send/retry/new-chat/inspector-open actions shared by the composer, thread,
 * and inspector host. Kept out of the shell so the shell stays composition.
 */
export function useChatActions(deps: UseChatActionsDeps) {
  const {
    chat,
    readyDocumentIds,
    selectedDocumentIds,
    draft,
    explicitScopeIds,
    canSend,
    sendBusy,
    centerScrollTop,
    invokerRef,
    centerScrollRef,
    saveCenterScroll,
    openSurface,
    clearDeleteTarget,
    closeSurfaces,
    clearDraft,
    restoreDraft,
    setInspector,
    resetConversationUrl,
    inspector,
    draftId,
    invalidateInspectorRef,
  } = deps;

  async function handleSend() {
    if (!canSend || sendBusy) {
      return;
    }
    const submittedDraft = draft;
    clearDraft();
    const outcome = await chat.sendMessage({
      question: submittedDraft,
      scopeDocumentIds: explicitScopeIds,
    });
    if (outcome === "rejected") {
      restoreDraft(submittedDraft);
    }
  }

  function handleRetry(turn: ChatTurnView, invoker: HTMLElement) {
    const decision = resolveRetryScope({
      storedScopeDocumentIds: chat.storedScopeFor(turn.clientTurnKey),
      readyDocumentIds,
      composerSelectionIds: selectedDocumentIds,
    });
    if (decision.kind === "needs-selection") {
      openSurface("scope", invoker);
      return;
    }
    void chat.retryTurn({
      clientTurnKey: turn.clientTurnKey,
      scopeDocumentIds: decision.scopeDocumentIds,
    });
  }

  function openInspectorFor(
    clientTurnKey: string,
    citation: CitationSnapshot,
    invoker: HTMLElement,
    opposing?: { clientTurnKey: string; citation: CitationSnapshot },
  ) {
    saveCenterScroll();
    invokerRef.current = invoker;
    clearDeleteTarget();
    closeSurfaces();
    setInspector({
      clientTurnKey,
      marker: citation.marker,
      opposingClientTurnKey: opposing?.clientTurnKey,
      opposingMarker: opposing?.citation.marker,
      selectedMarker: citation.marker,
    });
  }

  function closeInspectorBase() {
    const fallback = document.getElementById(draftId);
    const target = closeFocusTarget(invokerRef.current, fallback);
    setInspector(null);
    if (target) {
      target.focus({ preventScroll: true });
    }
    if (centerScrollRef.current) {
      centerScrollRef.current.scrollTop = centerScrollTop;
    }
  }

  const inspectorHistory = useInspectorHistory({
    selection: inspector,
    conversationId: chat.conversationId,
    getConversation,
    onAdoptDetail: chat.adoptDetail,
    handleUnauthorized: chat.handleUnauthorized,
    onClose: closeInspectorBase,
    onOpen: setInspector,
    invalidateRef: invalidateInspectorRef,
  });

  function handleNewChat() {
    inspectorHistory.invalidate();
    chat.resetChat();
    setInspector(null);
    resetConversationUrl();
  }

  return {
    handleNewChat,
    handleSend,
    handleRetry,
    openInspectorFor,
    closeInspector: inspectorHistory.requestClose,
  };
}
