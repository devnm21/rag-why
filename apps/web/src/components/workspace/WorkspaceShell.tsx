"use client";

import { assertNever, type DocumentSummary } from "@rag/shared";
import { FolderOpen, Plus, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import {
  checkUpload,
  createDocument,
  createVersion,
  deleteDocument,
  DocumentApiError,
  isUnauthorized,
  listDocuments,
  retryVersion,
} from "../../lib/api";
import { OverlayDialog } from "../ui/OverlayDialog";
import { BriefDialog, DeleteDialog, ScopeDialog } from "./DocumentDialogs";
import { UploadPanel, type UploadItem } from "./UploadPanel";
import { VaultPanel, type CatalogState } from "./VaultPanel";
import {
  displayMessageForError,
  filterDocumentsBySearch,
  formatScopeLabel,
  initialWorkspaceState,
  isAskable,
  mergeDocumentLists,
  planPreflight,
  readyDocuments,
  removeDocument,
  toWorkspaceDocument,
  upsertDocument,
  workspaceReducer,
  type PreflightChoice,
  type WorkspaceDocument,
  type WorkspaceShellProps,
} from "./workspace-model";

type Viewport = "desktop" | "tablet" | "mobile";

const POLL_INTERVAL_MS = 2500;

function viewportFromMatches(desktop: boolean, tablet: boolean): Viewport {
  if (desktop) return "desktop";
  if (tablet) return "tablet";
  return "mobile";
}

function errorMessage(error: unknown): string {
  if (error instanceof DocumentApiError) {
    return displayMessageForError(error.code, error.message);
  }
  return "Something went wrong. Please try again.";
}

let uploadItemCounter = 0;

function newUploadItem(file: File): UploadItem {
  uploadItemCounter += 1;
  return {
    id: `upload-${Date.now()}-${uploadItemCounter}`,
    file,
    fileName: file.name,
    stage: "checking",
    message: null,
    preflight: null,
    documentId: null,
  };
}

export function WorkspaceShell({ email, initialTheme }: WorkspaceShellProps) {
  const router = useRouter();
  const [state, dispatch] = useReducer(workspaceReducer, initialWorkspaceState);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>([]);
  const [catalogState, setCatalogState] = useState<CatalogState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploadItems, setUploadItems] = useState<readonly UploadItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const centerScrollRef = useRef<HTMLElement>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const documentsButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const documentsRef = useRef<readonly DocumentSummary[]>([]);
  const tombstonesRef = useRef<Set<string>>(new Set());
  const pollSeqRef = useRef(0);
  const lastAppliedPollSeqRef = useRef(0);
  const pollInFlightRef = useRef(false);

  const searchId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const askDescriptionId = `ask-desc-${searchId}`;
  const draftId = `draft-${searchId}`;

  const workspaceDocuments = useMemo(
    () => documents.map(toWorkspaceDocument),
    [documents],
  );

  const applyDocuments = useCallback(
    (next: readonly DocumentSummary[]) => {
      documentsRef.current = next;
      setDocuments(next);
      const mapped = next.map(toWorkspaceDocument);
      dispatch({
        type: "documents-synced",
        presentIds: mapped.map((document) => document.id),
        askableIds: mapped.filter(isAskable).map((document) => document.id),
      });
    },
    [],
  );

  const handleUnauthorized = useCallback(
    (error: unknown): boolean => {
      if (isUnauthorized(error)) {
        router.replace("/sign-in");
        return true;
      }
      return false;
    },
    [router],
  );

  const loadCatalog = useCallback(async () => {
    setCatalogState("loading");
    setLoadError(null);
    try {
      const fresh = await listDocuments();
      applyDocuments(mergeDocumentLists(documentsRef.current, fresh, tombstonesRef.current));
      setCatalogState("ready");
    } catch (error) {
      if (handleUnauthorized(error)) {
        return;
      }
      setCatalogState("error");
      setLoadError(errorMessage(error));
    }
  }, [applyDocuments, handleUnauthorized]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const hasPending = documents.some(
    (document) =>
      document.latestVersion?.status === "queued" ||
      document.latestVersion?.status === "processing",
  );

  useEffect(() => {
    if (!hasPending) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || pollInFlightRef.current) {
        return;
      }
      pollInFlightRef.current = true;
      pollSeqRef.current += 1;
      const seq = pollSeqRef.current;
      void listDocuments()
        .then((fresh) => {
          if (seq < lastAppliedPollSeqRef.current) {
            return;
          }
          lastAppliedPollSeqRef.current = seq;
          applyDocuments(
            mergeDocumentLists(documentsRef.current, fresh, tombstonesRef.current),
          );
        })
        .catch((error: unknown) => {
          handleUnauthorized(error);
        })
        .finally(() => {
          pollInFlightRef.current = false;
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [applyDocuments, handleUnauthorized, hasPending]);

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

  // Reflect polled outcomes back onto batch items still marked Preparing.
  useEffect(() => {
    setUploadItems((previous) => {
      let changed = false;
      const next = previous.map((item) => {
        if (!item.documentId || (item.stage !== "preparing" && item.stage !== "storing")) {
          return item;
        }
        const doc = workspaceDocuments.find((d) => d.id === item.documentId);
        if (!doc) {
          return item;
        }
        if (isAskable(doc)) {
          changed = true;
          return { ...item, stage: "ready" as const, message: null };
        }
        if (doc.lifecycle === "failed") {
          changed = true;
          return {
            ...item,
            stage: "failed" as const,
            message: doc.failureMessage ?? "This file could not be prepared.",
          };
        }
        return item;
      });
      return changed ? next : previous;
    });
  }, [workspaceDocuments]);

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

  async function confirmDelete() {
    const target = deleteTarget;
    if (!target || deleting) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDocument(target.id);
      tombstonesRef.current.add(target.id);
      applyDocuments(removeDocument(documentsRef.current, target.id));
      dispatch({ type: "document-removed", documentId: target.id });
      setDeleteTarget(null);
    } catch (error) {
      if (!handleUnauthorized(error)) {
        setDeleteError(errorMessage(error));
      }
    } finally {
      setDeleting(false);
    }
  }

  async function handleRetryDocument(document: WorkspaceDocument) {
    if (!document.latestVersionId) {
      return;
    }
    setActionError(null);
    try {
      const updated = await retryVersion(document.id, document.latestVersionId);
      applyDocuments(upsertDocument(documentsRef.current, updated, tombstonesRef.current));
    } catch (error) {
      if (!handleUnauthorized(error)) {
        setActionError(errorMessage(error));
      }
    }
  }

  function updateUploadItem(itemId: string, patch: Partial<UploadItem>) {
    setUploadItems((previous) =>
      previous.map((item) => (item.id === itemId ? { ...item, ...patch } : item)),
    );
  }

  async function storeAsNew(item: UploadItem) {
    updateUploadItem(item.id, { stage: "storing", message: null });
    try {
      const created = await createDocument(item.file);
      applyDocuments(upsertDocument(documentsRef.current, created, tombstonesRef.current));
      updateUploadItem(item.id, {
        stage: "preparing",
        documentId: created.id,
        message: null,
      });
    } catch (error) {
      if (!handleUnauthorized(error)) {
        updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
      }
    }
  }

  async function storeAsUpdate(item: UploadItem, targetDocumentId: string) {
    updateUploadItem(item.id, { stage: "storing", message: null });
    try {
      const updated = await createVersion(targetDocumentId, item.file);
      applyDocuments(upsertDocument(documentsRef.current, updated, tombstonesRef.current));
      updateUploadItem(item.id, {
        stage: "preparing",
        documentId: updated.id,
        message: null,
      });
    } catch (error) {
      if (!handleUnauthorized(error)) {
        updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
      }
    }
  }

  async function processBatch(items: readonly UploadItem[]) {
    for (const item of items) {
      try {
        const preflight = await checkUpload(item.file);
        const plan = planPreflight(preflight, null);
        switch (plan.kind) {
          case "new-document":
            await storeAsNew(item);
            break;
          case "needs-choice":
          case "needs-target":
            updateUploadItem(item.id, {
              stage: "needs-choice",
              preflight,
              message: null,
            });
            break;
          case "update-version":
          case "keep-separate":
          case "cancelled":
            updateUploadItem(item.id, { stage: "cancelled", preflight });
            break;
          default:
            assertNever(plan);
        }
      } catch (error) {
        if (!handleUnauthorized(error)) {
          updateUploadItem(item.id, { stage: "failed", message: errorMessage(error) });
        }
      }
    }
  }

  function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) {
      return;
    }
    const items = Array.from(fileList).map(newUploadItem);
    setUploadItems((previous) => [...previous, ...items]);
    void processBatch(items);
  }

  function handleResolveChoice(item: UploadItem, choice: PreflightChoice) {
    if (!item.preflight) {
      return;
    }
    const plan = planPreflight(item.preflight, choice);
    switch (plan.kind) {
      case "cancelled":
        updateUploadItem(item.id, { stage: "cancelled", message: null });
        break;
      case "keep-separate":
        void storeAsNew(item);
        break;
      case "update-version":
        void storeAsUpdate(item, plan.documentId);
        break;
      case "needs-choice":
      case "needs-target":
        updateUploadItem(item.id, {
          stage: "needs-choice",
          message: "Choose which document this file should update.",
        });
        break;
      case "new-document":
        void storeAsNew(item);
        break;
      default:
        assertNever(plan);
    }
  }

  function chooseFiles() {
    fileInputRef.current?.click();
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
                const meta = [brief.docType, brief.effectiveDate].filter(Boolean);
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
