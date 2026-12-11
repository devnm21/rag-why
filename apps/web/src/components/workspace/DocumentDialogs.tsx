import type { RefObject } from "react";
import { OverlayDialog } from "../ui/OverlayDialog";
import type { WorkspaceDocument } from "./workspace-model";

type ScopeDialogProps = {
  readyDocuments: readonly WorkspaceDocument[];
  selectedDocumentIds: readonly string[];
  checkboxIdPrefix: string;
  invokerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onToggle: (documentId: string) => void;
};

export function ScopeDialog({
  readyDocuments,
  selectedDocumentIds,
  checkboxIdPrefix,
  invokerRef,
  onClose,
  onToggle,
}: ScopeDialogProps) {
  return (
    <OverlayDialog title="Choose documents" closeLabel="Done" invokerRef={invokerRef} onClose={onClose}>
      {readyDocuments.length === 0 ? (
        <p className="ws-empty-text">No documents to choose yet.</p>
      ) : (
        <ul className="ws-scope-list">
          {readyDocuments.map((document) => {
            const checkboxId = `scope-${checkboxIdPrefix}-${document.id}`;
            const label = `Include ${document.name} ${document.versionLabel ?? ""} in the next question`.trim();
            return (
              <li key={document.id}>
                <label htmlFor={checkboxId} className="ws-scope-option">
                  <input
                    id={checkboxId}
                    type="checkbox"
                    aria-label={label}
                    checked={selectedDocumentIds.includes(document.id)}
                    onChange={() => onToggle(document.id)}
                  />
                  <span>{document.name} {document.versionLabel}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </OverlayDialog>
  );
}

type BriefDialogProps = {
  document: WorkspaceDocument;
  invokerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onStarterQuestion: (documentId: string, question: string) => void;
};

export function BriefDialog({ document, invokerRef, onClose, onStarterQuestion }: BriefDialogProps) {
  const { brief } = document;
  if (!brief) {
    return null;
  }
  return (
    <OverlayDialog title={document.name} closeLabel="Close" invokerRef={invokerRef} onClose={onClose}>
      <div className="ws-brief-detail">
        <p className="ws-detail-meta">
          {document.versionLabel ? (
            <span className="ws-version-badge tabular-nums">{document.versionLabel}</span>
          ) : null}
        </p>
        {brief.docType ? (
          <p><span className="ws-detail-label">Type:</span> {brief.docType}</p>
        ) : null}
        {brief.effectiveDate ? (
          <p><span className="ws-detail-label">Effective:</span> {brief.effectiveDate}</p>
        ) : null}
        {brief.pageLabel ? (
          <p><span className="ws-detail-label">Pages:</span> <span className="tabular-nums">{brief.pageLabel}</span></p>
        ) : null}
        <p>{brief.summary}</p>
        <div className="ws-starter-list">
          {brief.starterQuestions.map((question) => (
            <button
              key={question}
              type="button"
              className="ws-starter-button"
              onClick={() => onStarterQuestion(document.id, question)}
            >
              {question}
            </button>
          ))}
        </div>
      </div>
    </OverlayDialog>
  );
}

type DeleteDialogProps = {
  documentName: string;
  confirming: boolean;
  errorMessage: string | null;
  invokerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onConfirm: () => void;
};

export function DeleteDialog({
  documentName,
  confirming,
  errorMessage,
  invokerRef,
  onClose,
  onConfirm,
}: DeleteDialogProps) {
  return (
    <OverlayDialog
      title={`Delete ${documentName}?`}
      closeLabel="Cancel"
      invokerRef={invokerRef}
      onClose={onClose}
    >
      <div className="ws-brief-detail">
        <p>
          <strong>This permanently deletes this document.</strong>
        </p>
        <ul className="ws-delete-facts">
          <li>
            Access, rows, and saved excerpts are removed immediately. Nothing from this
            document can be found, opened, or cited again.
          </li>
          <li>
            Earlier answer text is preserved; its citations become Source deleted with no
            excerpt.
          </li>
          <li>The stored file is purged in the background.</li>
        </ul>
        {errorMessage ? (
          <p className="ws-doc-failure" role="alert">{errorMessage}</p>
        ) : null}
        <div className="ws-row-actions">
          <button
            type="button"
            className="ws-button-secondary"
            disabled={confirming}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="ws-button-danger"
            disabled={confirming}
            onClick={onConfirm}
          >
            {confirming ? "Deleting…" : "Delete document"}
          </button>
        </div>
      </div>
    </OverlayDialog>
  );
}
