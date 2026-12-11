"use client";

import { FolderOpen, Plus, Send } from "lucide-react";
import { useEffect, useId, useReducer, useRef, useState } from "react";
import { OverlayDialog } from "../ui/OverlayDialog";
import { BriefDialog, DeleteDialog, ScopeDialog } from "./DocumentDialogs";
import { UploadPanel } from "./UploadPanel";
import { useDocumentCatalog } from "./useDocumentCatalog";
import { VaultPanel } from "./VaultPanel";
import {
  filterDocumentsBySearch,
  formatScopeLabel,
  initialWorkspaceState,
  readyDocuments,
  workspaceReducer,
  type WorkspaceDocument,
  type WorkspaceShellProps,
} from "./workspace-model";

type Viewport = "desktop" | "tablet" | "mobile";

function viewportFromMatches(desktop: boolean, tablet: boolean): Viewport {
  if (desktop) return "desktop";
  if (tablet) return "tablet";
  return "mobile";
}

export function WorkspaceShell({ email, initialTheme }: WorkspaceShellProps) {
  const [state, dispatch] = useReducer(workspaceReducer, initialWorkspaceState);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const centerScrollRef = useRef<HTMLElement>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const documentsButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const askDescriptionId = `ask-desc-${searchId}`;
  const draftId = `draft-${searchId}`;

  const {
    workspaceDocuments,
    catalogState,
    loadError,
    loadCatalog,
    actionError,
    uploadItems,
    fileInputRef,
    chooseFiles,
    handleFilesSelected,
    handleResolveChoice,
    handleRetryDocument,
    deleteTarget,
    setDeleteTarget,
    deleteError,
    setDeleteError,
    deleting,
    confirmDelete,
  } = useDocumentCatalog(dispatch);

  useEffect(() => {
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    const tabletQuery = window.matchMedia("(min-width: 768px)");
    const update = () =>
      setViewport(viewportFromMatches(desktopQuery.matches, tabletQuery.matches));
    update();
    desktopQuery.addEventListener("change", update);
    tabletQuery.addEventListener("change", update);
    return () => {
      desktopQuery.removeEventListener("change", update);
      tabletQuery.removeEventListener("change", update);
    };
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

  const vaultPanel = (
    <VaultPanel
      documents={workspaceDocuments}
      filteredDocuments={filteredDocuments}
      searchQuery={state.searchQuery}
      inspectedDocumentId={state.inspectedDocumentId}
      email={email}
      initialTheme={initialTheme}
      searchId={`search-${searchId}`}
      searchInputRef={searchInputRef}
      catalogState={catalogState}
      loadErrorMessage={loadError}
      onRetryLoad={() => void loadCatalog()}
      onSearchChange={(query) => dispatch({ type: "search-changed", query })}
      onInspectDocument={(documentId) => dispatch({ type: "inspect-document", documentId })}
      onInspectBrief={handleInspectBrief}
      onChooseFiles={chooseFiles}
      onRetryDocument={(document) => void handleRetryDocument(document)}
      onDeleteRequest={handleDeleteRequest}
    />
  );

  const overlayOpen = vaultDialogOpen || scopeDialogOpen || briefDialogOpen || deleteDialogOpen;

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
            onClick={() => dispatch({ type: "new-chat" })}
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            New chat
          </button>
        </div>
        <div className="ws-center-scroll">
          <h1 className="ws-page-title">Document briefs</h1>
          <UploadPanel
            items={uploadItems}
            onChooseFiles={chooseFiles}
            onResolveChoice={handleResolveChoice}
          />
          {actionError ? (
            <p className="ws-doc-failure ws-action-error" role="alert">{actionError}</p>
          ) : null}
          {catalogState === "loading" ? (
            <p className="ws-empty-text" role="status">Loading documents…</p>
          ) : catalogState === "error" ? (
            <div className="ws-empty ws-empty--orientation" role="alert">
              <p className="ws-empty-title">Documents could not be loaded.</p>
              <p className="ws-empty-text">{loadError ?? "Something went wrong."}</p>
              <button
                type="button"
                className="ws-button-secondary"
                onClick={() => void loadCatalog()}
              >
                Try again
              </button>
            </div>
          ) : ready.length === 0 ? (
            <div className="ws-empty ws-empty--orientation">
              <p className="ws-empty-title">No briefs yet.</p>
              <p className="ws-empty-text">A brief appears here when a document is ready.</p>
            </div>
          ) : visibleBriefs.length === 0 ? (
            <p className="ws-empty-text">No documents match your search.</p>
          ) : (
            <div className="ws-brief-grid">
              {visibleBriefs.map((document) => {
                const brief = document.brief;
                if (!brief) return null;
                const meta = [brief.docType, brief.effectiveDate, brief.pageLabel].filter(
                  (value): value is string => Boolean(value),
                );
                return (
                  <article key={document.id} className="ws-brief-card">
                    <div className="ws-brief-card-head">
                      <h2 className="ws-brief-title">{document.name}</h2>
                      {document.versionLabel ? (
                        <span className="ws-version-badge tabular-nums">{document.versionLabel}</span>
                      ) : null}
                    </div>
                    {meta.length > 0 ? (
                      <p className="ws-brief-meta tabular-nums">{meta.join(" · ")}</p>
                    ) : null}
                    {document.updateState === "preparing" ? (
                      <p className="ws-empty-text">
                        A new file is preparing. Questions still use this version.
                      </p>
                    ) : null}
                    {document.updateState === "failed" ? (
                      <p className="ws-empty-text">
                        The new file failed. Questions still use this version.
                      </p>
                    ) : null}
                    <p className="ws-brief-summary">{brief.summary}</p>
                    <div className="ws-starter-list">
                      {brief.starterQuestions.map((question) => (
                        <button
                          key={question}
                          type="button"
                          className="ws-starter-button"
                          onClick={() =>
                            dispatch({ type: "starter-question-selected", documentId: document.id, question })
                          }
                        >
                          {question}
                        </button>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <div className="ws-composer">
          <p className="ws-scope-line">
            <span className="ws-scope-prefix">Scope for next question:</span>{" "}
            <span>{scopeLabel.text}</span>
            {scopeLabel.countLabel ? <span> {scopeLabel.countLabel}</span> : null}
          </p>
          <div className="ws-composer-row">
            <label htmlFor={draftId} className="sr-only">Question</label>
            <textarea
              id={draftId}
              className="ws-input ws-composer-input"
              rows={2}
              placeholder={
                scopeLabel.countLabel === null
                  ? "Choose documents before asking."
                  : "Ask in the scope shown above…"
              }
              value={state.draft}
              onChange={(event) => dispatch({ type: "draft-changed", draft: event.target.value })}
            />
            <button
              type="button"
              className="ws-button-primary ws-ask-button"
              disabled
              aria-disabled="true"
              aria-describedby={askDescriptionId}
            >
              Ask
              <Send className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="ws-composer-foot">
            <button
              type="button"
              className="ws-button-secondary"
              aria-haspopup="dialog"
              onClick={(event) => openSurface("scope", event.currentTarget)}
            >
              Choose documents
            </button>
            <p id={askDescriptionId} className="ws-ask-desc">Asking isn&apos;t available yet.</p>
          </div>
        </div>
      </section>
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
          onClose={() => dispatch({ type: "close-surface" })}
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
    </main>
  );
}
