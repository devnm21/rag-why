import { FileText, Search } from "lucide-react";
import { SignOutButton } from "../auth/SignOutButton";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Theme } from "../../lib/theme";
import type { WorkspaceDocument } from "./workspace-model";

type VaultPanelProps = {
  documents: readonly WorkspaceDocument[];
  filteredDocuments: readonly WorkspaceDocument[];
  searchQuery: string;
  inspectedDocumentId: string | null;
  email: string | null;
  initialTheme: Theme;
  searchId: string;
  onSearchChange: (query: string) => void;
  onInspectDocument: (documentId: string) => void;
  onInspectBrief: (documentId: string, invoker: HTMLElement) => void;
};

export function VaultPanel({
  documents,
  filteredDocuments,
  searchQuery,
  inspectedDocumentId,
  email,
  initialTheme,
  searchId,
  onSearchChange,
  onInspectDocument,
  onInspectBrief,
}: VaultPanelProps) {
  return (
    <div className="ws-vault-inner">
      <div className="ws-vault-scroll">
        <p className="ws-wordmark">ViralLens</p>
        <p className="ws-wordmark-sub">Document Chat</p>

        <div className="ws-field">
          <label htmlFor={searchId} className="ws-label">
            Search documents
          </label>
          <div className="ws-search-wrap">
            <Search className="ws-search-icon h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <input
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
        {documents.length === 0 ? (
          <div className="ws-empty">
            <FileText className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            <p className="ws-empty-title">No documents yet.</p>
            <p className="ws-empty-text">Documents you add will show up here.</p>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <p className="ws-empty-text">No documents match your search.</p>
        ) : (
          <ul className="ws-doc-list">
            {filteredDocuments.map((document) => {
              const inspected = document.id === inspectedDocumentId;
              return (
                <li key={document.id} className={`ws-doc-row${inspected ? " ws-doc-row--inspected" : ""}`}>
                  <button
                    type="button"
                    className="ws-doc-main"
                    aria-current={inspected ? "true" : undefined}
                    onClick={() => onInspectDocument(document.id)}
                  >
                    <span className="ws-doc-name">{document.name}</span>
                    <span className="ws-version-badge tabular-nums">{document.versionLabel}</span>
                  </button>
                  {document.brief !== null ? (
                    <button
                      type="button"
                      className="ws-button-secondary ws-inspect-brief"
                      onClick={(event) => onInspectBrief(document.id, event.currentTarget)}
                    >
                      Inspect brief
                    </button>
                  ) : null}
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
