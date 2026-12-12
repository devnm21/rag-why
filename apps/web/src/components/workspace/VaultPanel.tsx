"use client";

import { assertNever, type ConversationSummary } from "@rag/shared";
import { FileText, Plus, Search } from "lucide-react";
import React, { useRef, useState, type DragEvent, type RefObject } from "react";
import { ThemeToggle } from "../ui/ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import type { Theme } from "../../lib/theme";
import { RecentChats } from "./RecentChats";
import { applyVaultDrag, dragCarriesFiles, dropzoneClassName } from "./vault-drop";
import type { WorkspaceDocument } from "./workspace-model";

export type CatalogState = "loading" | "ready" | "error";

type VaultPanelProps = {
  documents: readonly WorkspaceDocument[];
  filteredDocuments: readonly WorkspaceDocument[];
  searchQuery: string;
  email: string | null;
  initialTheme: Theme;
  searchId: string;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  catalogState: CatalogState;
  loadErrorMessage: string | null;
  onRetryLoad: () => void;
  onSearchChange: (query: string) => void;
  onInspectBrief: (documentId: string, invoker: HTMLElement) => void;
  onChooseFiles: () => void;
  onReplaceDocument: (documentId: string) => void;
  onRetryDocument: (document: WorkspaceDocument) => void;
  onDeleteRequest: (document: WorkspaceDocument, invoker: HTMLElement) => void;
  conversations: readonly ConversationSummary[];
  conversationsReady: boolean;
  activeConversationId: string | null;
  onOpenConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => void;
  onFilesDropped: (files: FileList) => void;
};

function lifecycleLabel(document: WorkspaceDocument): string {
  switch (document.lifecycle) {
    case "ready":
      return "Ready";
    case "failed":
      return "Failed";
    case "preparing":
      return "Preparing";
    default:
      return assertNever(document.lifecycle);
  }
}

export function VaultPanel({
  documents,
  filteredDocuments,
  searchQuery,
  email,
  initialTheme,
  searchId,
  searchInputRef,
  catalogState,
  loadErrorMessage,
  onRetryLoad,
  onSearchChange,
  onInspectBrief,
  onChooseFiles,
  onReplaceDocument,
  onRetryDocument,
  onDeleteRequest,
  conversations,
  conversationsReady,
  activeConversationId,
  onOpenConversation,
  onDeleteConversation,
  onFilesDropped,
}: VaultPanelProps) {
  const [dropActive, setDropActive] = useState(false);
  const dropPhaseRef = useRef<"idle" | "active">("idle");

  function onVaultDrag(event: DragEvent<HTMLDivElement>, kind: "enter" | "over" | "leave" | "drop") {
    const files = event.dataTransfer?.files;
    const result = applyVaultDrag({
      kind,
      phase: dropPhaseRef.current,
      carriesFiles: dragCarriesFiles(event.dataTransfer?.types),
      leavingIntoChild:
        kind === "leave" &&
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget),
      fileCount: files?.length ?? 0,
    });
    if (result.preventDefault) {
      event.preventDefault();
    }
    if (result.phase !== dropPhaseRef.current) {
      dropPhaseRef.current = result.phase;
      setDropActive(result.phase === "active");
    }
    if (result.dropped && files) {
      onFilesDropped(files);
    }
  }

  return (
    <div className="ws-vault-inner">
      <div className="ws-vault-scroll">
        <p className="ws-wordmark">ViralLens</p>
        <p className="ws-wordmark-sub">Document Chat</p>

        <div
          className={dropzoneClassName(dropActive ? "active" : "idle")}
          onDragEnter={(event) => onVaultDrag(event, "enter")}
          onDragOver={(event) => onVaultDrag(event, "over")}
          onDragLeave={(event) => onVaultDrag(event, "leave")}
          onDrop={(event) => onVaultDrag(event, "drop")}
        >
          <button
            type="button"
            className="ws-button-primary ws-upload-button"
            onClick={onChooseFiles}
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Upload documents
          </button>
          <p className="ws-drop-hint">Drop files here or upload</p>
          <p className="ws-upload-limits tabular-nums">
            PDF, MD, TXT, CSV · 25 MB max
          </p>
          <p className="ws-data-note">
            PDFs: 150 pages max. AI processes text and some page images.
          </p>
        </div>

        <div className="ws-field">
          <label htmlFor={searchId} className="ws-label">
            Search documents
          </label>
          <div className="ws-search-wrap">
            <Search className="ws-search-icon h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={searchInputRef}
              id={searchId}
              type="search"
              className="ws-input ws-search-input"
              placeholder="Search by name"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>
        </div>

        <h2 className="ws-section-heading">Your documents</h2>
        {catalogState === "loading" ? (
          <p className="ws-empty-text" role="status">Loading documents…</p>
        ) : catalogState === "error" ? (
          <div className="ws-empty" role="alert">
            <p className="ws-empty-title">Documents could not be loaded.</p>
            <p className="ws-empty-text">{loadErrorMessage ?? "Something went wrong."}</p>
            <button type="button" className="ws-button-secondary" onClick={onRetryLoad}>
              Try again
            </button>
          </div>
        ) : documents.length === 0 ? (
          <div className="ws-empty">
            <FileText className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            <p className="ws-empty-title">No documents yet.</p>
            <button type="button" className="ws-button-secondary" onClick={onChooseFiles}>
              Choose files
            </button>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <p className="ws-empty-text">No documents match your search.</p>
        ) : (
          <ul className="ws-doc-list">
            {filteredDocuments.map((document) => (
              <li key={document.id} className="ws-doc-row">
                <div className="ws-doc-main">
                  <span className="ws-doc-name">{document.name}</span>
                  <span className="ws-row-badges">
                    <span className={`ws-status-badge ws-status-badge--${document.lifecycle}`}>
                      {lifecycleLabel(document)}
                    </span>
                    {document.updateState !== "none" ? (
                      <span className={`ws-status-badge ws-status-badge--${document.updateState}`}>
                        {document.updateState === "preparing" ? "Updating" : "Update failed"}
                      </span>
                    ) : null}
                    {document.versionLabel ? (
                      <span className="ws-version-badge tabular-nums">{document.versionLabel}</span>
                    ) : null}
                  </span>
                </div>
                {document.failureMessage ? (
                  <p className="ws-doc-failure">{document.failureMessage}</p>
                ) : null}
                <div className="ws-row-actions">
                  {document.brief !== null ? (
                    <button
                      type="button"
                      className="ws-button-secondary ws-inspect-brief"
                      onClick={(event) => onInspectBrief(document.id, event.currentTarget)}
                    >
                      Inspect brief
                    </button>
                  ) : null}
                  {document.lifecycle === "ready" && document.updateState !== "preparing" ? (
                    <button
                      type="button"
                      className="ws-button-secondary"
                      onClick={() => onReplaceDocument(document.id)}
                    >
                      Replace
                    </button>
                  ) : null}
                  {document.retryable ? (
                    <button
                      type="button"
                      className="ws-button-secondary"
                      onClick={() => onRetryDocument(document)}
                    >
                      Retry
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ws-button-secondary"
                    onClick={(event) => onDeleteRequest(document, event.currentTarget)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <RecentChats
          conversations={conversations}
          ready={conversationsReady}
          activeConversationId={activeConversationId}
          onOpenConversation={onOpenConversation}
          onDeleteConversation={onDeleteConversation}
        />
      </div>

      <footer className="ws-vault-footer">
        <ThemeToggle initialTheme={initialTheme} />
        <AccountMenu email={email} />
      </footer>
    </div>
  );
}
