"use client";

import { FolderOpen, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { ChatComposer } from "../chat/ChatComposer";
import { WorkspaceInspector, type InspectorSelection } from "../chat/WorkspaceInspector";
import { useChatActions } from "../chat/useChatActions";
import { OverlayDialog } from "../ui/OverlayDialog";
import { BriefDialog, DeleteDialog, ScopeDialog } from "./DocumentDialogs";
import { useConversationActions, useConversationList } from "./useConversationList";
import { useDocumentCatalog } from "./useDocumentCatalog";
import { VaultPanel } from "./VaultPanel";
import { WorkspaceStage } from "./WorkspaceStage";
import {
  filterDocumentsBySearch,
  formatScopeLabel,
  initialWorkspaceState,
  readyDocuments,
  workspaceReducer,
  type WorkspaceDocument,
  type WorkspaceShellProps,
} from "./workspace-model";
import { canSendQuestion } from "../../lib/chat/composer";
import { inspectorPresentation } from "../../lib/chat/focus";
import { isConversationId, useConversationChat } from "../../lib/chat/useConversationChat";

type Viewport = "desktop" | "tablet" | "mobile";

function viewportFromMatches(desktop: boolean, tablet: boolean): Viewport {
  if (desktop) return "desktop";
  if (tablet) return "tablet";
  return "mobile";
}

export function WorkspaceShell({ email, initialTheme, initialConversationId }: WorkspaceShellProps) {
  const router = useRouter();
  const [state, dispatch] = useReducer(workspaceReducer, initialWorkspaceState);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const [inspectorWidth, setInspectorWidth] = useState(1440);
  const [inspector, setInspector] = useState<InspectorSelection | null>(null);
  const unauthorizedRef = useRef(false);
  const invalidateInspectorRef = useRef<(() => void) | null>(null);
  const initialLoadRef = useRef(false);
  const centerScrollRef = useRef<HTMLElement>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const documentsButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const askDescriptionId = `ask-desc-${searchId}`;
  const draftId = `draft-${searchId}`;

  function handleUnauthorized() {
    invalidateInspectorRef.current?.();
    unauthorizedRef.current = true;
    setInspector(null);
    dispatch({ type: "new-chat" });
    router.replace("/sign-in");
  }

  const conversationList = useConversationList({
    onUnauthorized: handleUnauthorized,
  });

  const chat = useConversationChat({
    onUnauthorized: handleUnauthorized,
    onConversationIdChange: (conversationId) => {
      invalidateInspectorRef.current?.();
      if (conversationId !== null) {
        router.replace(`/workspace?conversation=${encodeURIComponent(conversationId)}`, {
          scroll: false,
        });
      }
    },
    onConversationCreated: conversationList.prepend,
    onConversationsChanged: conversationList.refresh,
  });

  const {
    workspaceDocuments,
    catalogState,
    loadError,
    loadCatalog,
    actionError,
    uploadItems,
    fileInputRef,
    replaceInputRef,
    chooseFiles,
    chooseReplacementFile,
    handleFilesSelected,
    handleReplacementFileSelected,
    handleResolveChoice,
    handleRetryDocument,
    deleteTarget,
    setDeleteTarget,
    deleteError,
    setDeleteError,
    deleting,
    confirmDelete,
  } = useDocumentCatalog(dispatch, {
    onDocumentDeleted: (documentId) => {
      chat.tombstoneDocument(documentId);
      void chat.reconcileConversation();
    },
    onUploadAttention: () => {
      dispatch({ type: "center-scroll-saved", scrollTop: 0 });
      if (state.openSurface === "vault") {
        dispatch({ type: "close-surface" });
      }
      if (centerScrollRef.current) {
        centerScrollRef.current.scrollTop = 0;
      }
    },
  });

  useEffect(() => {
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    const tabletQuery = window.matchMedia("(min-width: 768px)");
    const wideQuery = window.matchMedia("(min-width: 1280px)");
    const update = () => {
      setViewport(viewportFromMatches(desktopQuery.matches, tabletQuery.matches));
      setInspectorWidth(window.innerWidth);
    };
    update();
    desktopQuery.addEventListener("change", update);
    tabletQuery.addEventListener("change", update);
    wideQuery.addEventListener("change", update);
    return () => {
      desktopQuery.removeEventListener("change", update);
      tabletQuery.removeEventListener("change", update);
      wideQuery.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    if (initialLoadRef.current || !isConversationId(initialConversationId)) {
      return;
    }
    initialLoadRef.current = true;
    void chat.loadConversation(initialConversationId ?? "").then((loaded) => {
      if (!loaded && !unauthorizedRef.current) {
        router.replace("/workspace", { scroll: false });
      }
    });
    // Load once from the URL id; later changes arrive through the chat hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (state.openSurface === "none" && centerScrollRef.current) {
      centerScrollRef.current.scrollTop = state.centerScrollTop;
    }
  }, [state.openSurface, state.centerScrollTop]);

  function saveCenterScroll() {
    if (centerScrollRef.current) {
      dispatch({ type: "center-scroll-saved", scrollTop: centerScrollRef.current.scrollTop });
    }
  }

  function openSurface(surface: "vault" | "scope", invoker: HTMLElement) {
    saveCenterScroll();
    invokerRef.current = invoker;
    dispatch({ type: "open-surface", surface });
  }

  const isDesktop = viewport === "desktop";

  function handleInspectBrief(documentId: string, invoker: HTMLElement) {
    saveCenterScroll();
    invokerRef.current = isDesktop
      ? invoker
      : (documentsButtonRef.current ?? invoker);
    dispatch({ type: "inspect-brief", documentId });
  }

  function handleDeleteRequest(document: WorkspaceDocument, invoker: HTMLElement) {
    saveCenterScroll();
    invokerRef.current = isDesktop
      ? (searchInputRef.current ?? invoker)
      : (documentsButtonRef.current ?? invoker);
    setDeleteTarget(document);
    setDeleteError(null);
    dispatch({ type: "delete-document", documentId: document.id });
  }

  const filteredDocuments = filterDocumentsBySearch(workspaceDocuments, state.searchQuery);
  const ready = readyDocuments(workspaceDocuments);
  const visibleBriefs = filterDocumentsBySearch(ready, state.searchQuery);
  const scopeLabel = formatScopeLabel(workspaceDocuments, state.selectedDocumentIds);
  const inspectedDocument =
    workspaceDocuments.find((document) => document.id === state.inspectedDocumentId) ?? null;
  const vaultDialogOpen = state.openSurface === "vault" && !isDesktop;
  const scopeDialogOpen = state.openSurface === "scope";
  const briefDialogOpen =
    state.openSurface === "brief" && inspectedDocument?.brief != null;
  const deleteDialogOpen = state.openSurface === "delete" && deleteTarget !== null;
  const inspectedReadyDocument =
    inspectedDocument?.brief != null ? inspectedDocument : null;

  const inspectorPresentationKind = inspectorPresentation(inspectorWidth);
  const selectionReviewPending = state.selectionReviewIds.length > 0;
  const explicitScopeIds = ready
    .map((document) => document.id)
    .filter((id) => state.selectedDocumentIds.includes(id));
  const canSend = canSendQuestion({
    draft: state.draft,
    selectedDocumentIds: explicitScopeIds,
    selectionReviewPending,
  });
  const sendBusy = chat.busyTurnKey !== null || chat.loadingConversation;

  const { handleNewChat, handleSend, handleRetry, openInspectorFor, closeInspector } =
    useChatActions({
      chat,
      readyDocumentIds: ready.map((document) => document.id),
      selectedDocumentIds: state.selectedDocumentIds,
      draft: state.draft,
      explicitScopeIds,
      canSend,
      sendBusy,
      centerScrollTop: state.centerScrollTop,
      invokerRef,
      centerScrollRef,
      saveCenterScroll,
      openSurface: (surface, invoker) => openSurface(surface, invoker),
      clearDeleteTarget: () => {
        setDeleteTarget(null);
        setDeleteError(null);
      },
      closeSurfaces: () => dispatch({ type: "close-surface" }),
      clearDraft: () => dispatch({ type: "draft-changed", draft: "" }),
      restoreDraft: (restored) => dispatch({ type: "draft-restored", draft: restored }),
      setInspector,
      inspector,
      draftId,
      invalidateInspectorRef,
      resetConversationUrl: () => {
        dispatch({ type: "new-chat" });
        router.replace("/workspace", { scroll: false });
      },
    });

  const conversationActions = useConversationActions({
    activeConversationId: chat.conversationId,
    vaultDialogOpen,
    unauthorized: unauthorizedRef,
    loadConversation: chat.loadConversation,
    removeConversation: conversationList.removeConversation,
    onInvalidateInspector: () => {
      invalidateInspectorRef.current?.();
    },
    onCloseInspector: () => setInspector(null),
    onCloseVault: () => dispatch({ type: "close-surface" }),
    onDeletedActive: handleNewChat,
    replaceUrl: (href) => router.replace(href, { scroll: false }),
  });

  const activeVersionByDocumentId = useMemo(
    () =>
      new Map(
        workspaceDocuments.map((document) => [document.id, document.activeVersionId]),
      ),
    [workspaceDocuments],
  );

  const inspectorElement = inspector ? (
    <WorkspaceInspector
      selection={inspector}
      turns={chat.turns}
      activeVersionByDocumentId={activeVersionByDocumentId}
      presentation={inspectorPresentationKind}
      invokerRef={invokerRef}
      onSelectSource={(marker) =>
        setInspector((previous) =>
          previous ? { ...previous, selectedMarker: marker } : previous,
        )
      }
      onExactSourceMissing={() => void chat.reconcileConversation()}
      onClose={closeInspector}
    />
  ) : null;

  const vaultPanel = (
    <VaultPanel
      documents={workspaceDocuments}
      filteredDocuments={filteredDocuments}
      searchQuery={state.searchQuery}
      email={email}
      initialTheme={initialTheme}
      searchId={`search-${searchId}`}
      searchInputRef={searchInputRef}
      catalogState={catalogState}
      loadErrorMessage={loadError}
      onRetryLoad={() => void loadCatalog()}
      onSearchChange={(query) => dispatch({ type: "search-changed", query })}
      onInspectBrief={handleInspectBrief}
      onChooseFiles={chooseFiles}
      onReplaceDocument={chooseReplacementFile}
      onRetryDocument={(document) => void handleRetryDocument(document)}
      onDeleteRequest={handleDeleteRequest}
      conversations={conversationList.conversations}
      conversationsReady={conversationList.ready}
      activeConversationId={chat.conversationId}
      onOpenConversation={conversationActions.openConversation}
      onDeleteConversation={conversationActions.deleteConversationById}
      onFilesDropped={handleFilesSelected}
    />
  );

  const inspectorOverlayOpen =
    inspector !== null && inspectorPresentationKind !== "pane";
  const overlayOpen =
    vaultDialogOpen ||
    scopeDialogOpen ||
    briefDialogOpen ||
    deleteDialogOpen ||
    inspectorOverlayOpen;

  return (
    <main className="workspace-frame">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.md,.txt,.csv,application/pdf,text/markdown,text/plain,text/csv"
        className="ws-file-input"
        aria-label="Choose document files"
        onChange={(event) => {
          handleFilesSelected(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,.md,.txt,.csv,application/pdf,text/markdown,text/plain,text/csv"
        className="ws-file-input"
        aria-label="Choose replacement document file"
        onChange={(event) => {
          handleReplacementFileSelected(event.target.files);
          event.target.value = "";
        }}
      />
      <div className="ws-shell-body" inert={overlayOpen ? true : undefined}>
      {isDesktop ? (
        <aside className="ws-vault" aria-label="Document vault">
          {vaultPanel}
        </aside>
      ) : viewport === "tablet" ? (
        <nav className="ws-rail" aria-label="Workspace">
          <span className="ws-rail-mark" aria-hidden="true">V</span>
          <button
            ref={documentsButtonRef}
            type="button"
            className="ws-rail-button"
            aria-label="Documents"
            aria-haspopup="dialog"
            aria-expanded={state.openSurface === "vault"}
            onClick={(event) => openSurface("vault", event.currentTarget)}
          >
            <FolderOpen className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </nav>
      ) : null}

      <section
        ref={centerScrollRef}
        className="ws-center"
        aria-label="Workspace orientation and composer"
      >
        <div className="ws-title-row">
          {viewport === "mobile" ? (
            <button
              ref={documentsButtonRef}
              type="button"
              className="ws-button-secondary"
              aria-haspopup="dialog"
              aria-expanded={state.openSurface === "vault"}
              onClick={(event) => openSurface("vault", event.currentTarget)}
            >
              <FolderOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              Documents
            </button>
          ) : null}
          <button
            type="button"
            className="ws-button-secondary ws-new-chat"
            onClick={handleNewChat}
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            New chat
          </button>
        </div>
        <WorkspaceStage
          turns={chat.turns}
          loadingConversation={chat.loadingConversation}
          threadError={chat.threadError}
          storedScopeFor={chat.storedScopeFor}
          composerSelectionIds={state.selectedDocumentIds}
          catalogState={catalogState}
          isDesktop={isDesktop}
          loadError={loadError}
          readyDocuments={ready}
          visibleBriefs={visibleBriefs}
          uploadItems={uploadItems}
          actionError={actionError}
          onResolveChoice={handleResolveChoice}
          onRetryLoad={() => void loadCatalog()}
          onStarterQuestion={(documentId, question) =>
            dispatch({ type: "starter-question-selected", documentId, question })
          }
          onCitationClick={(clientTurnKey, citation, invoker) =>
            openInspectorFor(clientTurnKey, citation, invoker)
          }
          onInspectBoth={(clientTurnKey, left, right, invoker) =>
            openInspectorFor(clientTurnKey, left, invoker, {
              clientTurnKey,
              citation: right,
            })
          }
          onRetry={handleRetry}
          onCheckAgain={(clientTurnKey) => void chat.checkAgain(clientTurnKey)}
        />

        <ChatComposer
          draftId={draftId}
          askDescriptionId={askDescriptionId}
          draft={state.draft}
          scopeText={scopeLabel.text}
          scopeCountLabel={scopeLabel.countLabel}
          canSend={canSend}
          sendBusy={sendBusy}
          selectionReviewPending={selectionReviewPending}
          selectionReviewCount={state.selectionReviewIds.length}
          sendError={chat.sendError}
          onDraftChange={(draft) => dispatch({ type: "draft-changed", draft })}
          onSend={() => void handleSend()}
          onOpenScope={(invoker) => openSurface("scope", invoker)}
        />
      </section>
      {inspector && inspectorPresentationKind === "pane" ? inspectorElement : null}
      </div>

      {vaultDialogOpen ? (
        <OverlayDialog
          title="Documents"
          closeLabel="Close"
          variant={viewport === "mobile" ? "sheet" : "drawer"}
          invokerRef={invokerRef}
          onClose={() => dispatch({ type: "close-surface" })}
        >
          {vaultPanel}
        </OverlayDialog>
      ) : null}

      {scopeDialogOpen ? (
        <ScopeDialog
          readyDocuments={ready}
          selectedDocumentIds={state.selectedDocumentIds}
          checkboxIdPrefix={searchId}
          invokerRef={invokerRef}
          onClose={() => {
            dispatch({ type: "close-surface" });
            dispatch({ type: "selection-review-dismissed" });
          }}
          onToggle={(documentId) => dispatch({ type: "toggle-document-selected", documentId })}
        />
      ) : null}

      {briefDialogOpen && inspectedReadyDocument ? (
        <BriefDialog
          document={inspectedReadyDocument}
          invokerRef={invokerRef}
          onClose={() => dispatch({ type: "close-surface" })}
          onStarterQuestion={(documentId, question) =>
            dispatch({ type: "starter-question-selected", documentId, question })
          }
        />
      ) : null}

      {deleteDialogOpen && deleteTarget ? (
        <DeleteDialog
          documentName={deleteTarget.name}
          confirming={deleting}
          errorMessage={deleteError}
          invokerRef={invokerRef}
          onClose={() => {
            setDeleteTarget(null);
            setDeleteError(null);
            dispatch({ type: "close-surface" });
          }}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}

      {inspector && inspectorPresentationKind !== "pane" ? inspectorElement : null}
    </main>
  );
}
