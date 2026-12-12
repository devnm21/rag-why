import { useState } from "react";
import { assertNever, type UploadPreflightResponse } from "@rag/shared";
import { matchTargetLabel, type PreflightChoice } from "./workspace-model";

export type UploadItemStage =
  | "checking"
  | "needs-choice"
  | "storing"
  | "preparing"
  | "ready"
  | "failed"
  | "cancelled";

export type UploadItem = {
  id: string;
  file: File;
  fileName: string;
  stage: UploadItemStage;
  message: string | null;
  preflight: UploadPreflightResponse | null;
  documentId: string | null;
  /** Version id from the create or update response. Null until the API accepts the file. */
  versionId: string | null;
};

type UploadPanelProps = {
  items: readonly UploadItem[];
  inConversation: boolean;
  onChooseFiles: () => void;
  onResolveChoice: (item: UploadItem, choice: PreflightChoice) => void;
};

function stageBadge(stage: UploadItemStage): { label: string; classSuffix: string } {
  switch (stage) {
    case "checking":
      return { label: "Checking…", classSuffix: "preparing" };
    case "needs-choice":
      return { label: "Choose", classSuffix: "preparing" };
    case "storing":
      return { label: "Preparing", classSuffix: "preparing" };
    case "preparing":
      return { label: "Preparing", classSuffix: "preparing" };
    case "ready":
      return { label: "Ready", classSuffix: "ready" };
    case "failed":
      return { label: "Failed", classSuffix: "failed" };
    case "cancelled":
      return { label: "Cancelled", classSuffix: "failed" };
    default:
      return assertNever(stage);
  }
}

function ChoicePrompt({
  item,
  onResolveChoice,
}: {
  item: UploadItem;
  onResolveChoice: (item: UploadItem, choice: PreflightChoice) => void;
}) {
  const preflight = item.preflight;
  const [chosenTargetId, setChosenTargetId] = useState<string | null>(null);
  if (!preflight) {
    return null;
  }
  const singleMatch = preflight.matches[0];
  const effectiveTargetId =
    chosenTargetId ?? (preflight.matches.length === 1 ? (singleMatch?.id ?? null) : null);
  const groupName = `update-target-${item.id}`;
  return (
    <div className="ws-upload-choice">
      <p>
        <strong>
          This file looks like an update to &ldquo;{preflight.suggestedTitle}&rdquo;.
        </strong>{" "}
        Choose what to do with <span className="tabular-nums">{item.fileName}</span>:
      </p>
      {preflight.matches.length > 1 ? (
        <fieldset className="ws-match-fieldset">
          <legend>Which document should this update?</legend>
          <ul className="ws-scope-list">
            {preflight.matches.map((match) => {
              const radioId = `${groupName}-${match.id}`;
              return (
                <li key={match.id}>
                  <label htmlFor={radioId} className="ws-scope-option">
                    <input
                      id={radioId}
                      type="radio"
                      name={groupName}
                      checked={effectiveTargetId === match.id}
                      onChange={() => setChosenTargetId(match.id)}
                    />
                    <span>{matchTargetLabel(match)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : singleMatch ? (
        <p>
          This matches {matchTargetLabel(singleMatch)}. Updating replaces the current file
          for future answers once the new file is ready. This version stays usable until then.
        </p>
      ) : null}
      <div className="ws-row-actions">
        <button
          type="button"
          className="ws-button-primary"
          disabled={effectiveTargetId === null}
          onClick={() =>
            onResolveChoice(item, { action: "update", targetDocumentId: effectiveTargetId })
          }
        >
          Update
        </button>
        <button
          type="button"
          className="ws-button-secondary"
          onClick={() => onResolveChoice(item, { action: "keep-separate" })}
        >
          Keep as separate
        </button>
        <button
          type="button"
          className="ws-button-secondary"
          onClick={() => onResolveChoice(item, { action: "cancel" })}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function UploadPanel({ items, inConversation, onChooseFiles, onResolveChoice }: UploadPanelProps) {
  const visibleItems = inConversation
    ? items.filter(({ stage }) => stage !== "ready" && stage !== "cancelled")
    : items;
  if (inConversation && visibleItems.length === 0) {
    return null;
  }
  return (
    <section className="ws-upload-panel" aria-label="Upload documents">
      {!inConversation ? <div className="ws-upload-head">
        <div>
          <h2 className="ws-upload-title">Add documents</h2>
          <p className="ws-upload-limits tabular-nums">
            .pdf · .md · .txt · .csv · Up to 25 MB and 150 pages each
          </p>
          <p className="ws-data-note">
            Extracted document text, plus page images for table-heavy pages, are sent for
            processing. Deletion removes access and excerpts immediately and purges the
            file in the background.
          </p>
        </div>
        <button type="button" className="ws-button-primary" onClick={onChooseFiles}>
          Choose files
        </button>
      </div> : null}

      {visibleItems.length > 0 ? (
        <ul className="ws-upload-list" aria-live="polite">
          {visibleItems.map((item) => {
            const badge = stageBadge(item.stage);
            return (
              <li key={item.id} className="ws-upload-item">
                <div className="ws-upload-item-head">
                  <span className="ws-doc-name tabular-nums">{item.fileName}</span>
                  <span className={`ws-status-badge ws-status-badge--${badge.classSuffix}`}>
                    {badge.label}
                  </span>
                </div>
                {item.stage === "checking" ? (
                  <p className="ws-empty-text">Checking this file…</p>
                ) : null}
                {item.stage === "needs-choice" ? (
                  <ChoicePrompt item={item} onResolveChoice={onResolveChoice} />
                ) : null}
                {item.stage === "preparing" || item.stage === "storing" ? (
                  <p className="ws-empty-text">
                    Preparing. You can keep working with ready documents while this file
                    finishes.
                  </p>
                ) : null}
                {item.stage === "ready" ? (
                  <p className="ws-empty-text">Ready — this document can now be asked about.</p>
                ) : null}
                {item.stage === "failed" && item.message ? (
                  <p className="ws-doc-failure" role="alert">{item.message}</p>
                ) : null}
                {item.stage === "cancelled" ? (
                  <p className="ws-empty-text">Cancelled — nothing was stored for this file.</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
