import { assertNever } from "@rag/shared";
import { FileText, Plus, Search } from "lucide-react";
import type { RefObject } from "react";
import { SignOutButton } from "../auth/SignOutButton";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Theme } from "../../lib/theme";
import {
  isAskable,
  type WorkspaceDocument,
} from "./workspace-model";

export type CatalogState = "loading" | "ready" | "error";

type VaultPanelProps = {
  documents: readonly WorkspaceDocument[];
  filteredDocuments: readonly WorkspaceDocument[];
  searchQuery: string;
  inspectedDocumentId: string | null;
  email: string | null;
  initialTheme: Theme;
  searchId: string;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  catalogState: CatalogState;
  loadErrorMessage: string | null;
  onRetryLoad: () => void;
  onSearchChange: (query: string) => void;
  onInspectDocument: (documentId: string) => void;
  onInspectBrief: (documentId: string, invoker: HTMLElement) => void;
  onChooseFiles: () => void;
  onRetryDocument: (document: WorkspaceDocument) => void;
  onDeleteRequest: (document: WorkspaceDocument, invoker: HTMLElement) => void;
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
  inspectedDocumentId,
  email,
  initialTheme,
  searchId,
  searchInputRef,
  catalogState,
  loadErrorMessage,
  onRetryLoad,
  onSearchChange,
  onInspectDocument,
  onInspectBrief,
  onChooseFiles,
  onRetryDocument,
  onDeleteRequest,
}: VaultPanelProps) {
  return (
    <div className="ws-vault-inner">
      <div className="ws-vault-scroll">
        <p className="ws-wordmark">ViralLens</p>
        <p className="ws-wordmark-sub">Document Chat</p>

        <div className="ws-field">
          <button
            type="button"
            className="ws-button-primary ws-upload-button"
            onClick={onChooseFiles}
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Upload documents
          </button>
          <p className="ws-upload-limits tabular-nums">
            PDF · MD · TXT · CSV · ≤25 MB · ≤150 pages
          </p>
          <p className="ws-data-note">
            Extracted document text, plus page images for table-heavy pages, are sent for
            processing. Deletion removes access and excerpts immediately and purges the
            file in the background.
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
              placeholder="Search documents by name"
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
            <p className="ws-empty-text">Documents you add will show up here.</p>
            <button type="button" className="ws-button-secondary" onClick={onChooseFiles}>
              Choose files
            </button>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <p className="ws-empty-text">No documents match your search.</p>
        ) : (
          <ul className="ws-doc-list">
            {filteredDocuments.map((document) => {
              const inspected = document.id === inspectedDocumentId;
              const askable = isAskable(document);
              return (
                <li key={document.id} className={`ws-doc-row${inspected ? " ws-doc-row--inspected" : ""}`}>
                  {askable ? (
                    <button
                      type="button"
                      className="ws-doc-main"
                      aria-current={inspected ? "true" : undefined}
                      onClick={() => onInspectDocument(document.id)}
                    >
                      <span className="ws-doc-name">{document.name}</span>
                      <span className="ws-row-badges">
                        <span className={`ws-status-badge ws-status-badge--${document.lifecycle}`}>
                          {lifecycleLabel(document)}
                        </span>
                        {document.updateState !== "none" ? (
                          <span className={`ws-status-badge ws-status-badge--${document.updateState}`}>
                            {document.updateState === "preparing" ? "Preparing" : "Failed"}
                          </span>
                        ) : null}
                        {document.versionLabel ? (
                          <span className="ws-version-badge tabular-nums">{document.versionLabel}</span>
                        ) : null}
                      </span>
                    </button>
                  ) : (
                    <div className="ws-doc-main ws-doc-main--static">
                      <span className="ws-doc-name">{document.name}</span>
                      <span className={`ws-status-badge ws-status-badge--${document.lifecycle}`}>
                        {lifecycleLabel(document)}
                      </span>
                    </div>
                  )}
                  {document.updateState === "preparing" ? (
                    <p className="ws-empty-text">
                      New file is preparing. This version stays usable until it is ready.
                    </p>
                  ) : null}
                  {document.failureMessage ? (
                    <p className="ws-doc-failure">{document.failureMessage}</p>
                  ) : null}
                  {document.updateState === "failed" ? (
                    <p className="ws-empty-text">
                      The new file failed. This version stays usable.
                    </p>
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
              );
            })}
          </ul>
        )}
      </div>

      <footer className="ws-vault-footer">
        {email ? <p className="ws-footer-email">{email}</p> : null}
        <ThemeToggle initialTheme={initialTheme} />
        <SignOutButton />
      </footer>
    </div>
  );
}
