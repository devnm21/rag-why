"use client";

import React from "react";
import { Send } from "lucide-react";

export type ChatComposerProps = {
  draftId: string;
  askDescriptionId: string;
  draft: string;
  scopeText: string;
  scopeCountLabel: string | null;
  explicitScopeCount: number;
  canSend: boolean;
  sendBusy: boolean;
  selectionReviewPending: boolean;
  selectionReviewCount: number;
  sendError: string | null;
  onDraftChange: (draft: string) => void;
  onSendKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
  onOpenScope: (invoker: HTMLElement) => void;
};

export function ChatComposer({
  draftId,
  askDescriptionId,
  draft,
  scopeText,
  scopeCountLabel,
  explicitScopeCount,
  canSend,
  sendBusy,
  selectionReviewPending,
  selectionReviewCount,
  sendError,
  onDraftChange,
  onSendKeyDown,
  onSend,
  onOpenScope,
}: ChatComposerProps) {
  const askDescription = selectionReviewPending
    ? "Review your selection before asking."
    : explicitScopeCount === 0
      ? "Choose documents before asking."
      : draft.trim() === ""
        ? "Write a question to ask."
        : "Ask in the scope shown above.";

  return (
    <div className="ws-composer">
      {selectionReviewPending ? (
        <div className="ws-selection-review" role="alert">
          <p>
            {selectionReviewCount === 1
              ? "1 selected document is no longer available. "
              : `${selectionReviewCount} selected documents are no longer available. `}
            Review your selection before asking.
          </p>
          <button
            type="button"
            className="ws-button-secondary"
            aria-haspopup="dialog"
            onClick={(event) => onOpenScope(event.currentTarget)}
          >
            Review selection
          </button>
        </div>
      ) : null}
      {sendError ? (
        <p className="ws-doc-failure" role="alert">{sendError}</p>
      ) : null}
      <p className="ws-scope-line">
        <span className="ws-scope-prefix">Scope for next question:</span>{" "}
        <span>{scopeText}</span>
        {scopeCountLabel ? <span> {scopeCountLabel}</span> : null}
      </p>
      <div className="ws-composer-row">
        <label htmlFor={draftId} className="sr-only">Question</label>
        <textarea
          id={draftId}
          className="ws-input ws-composer-input"
          rows={2}
          placeholder={
            scopeCountLabel === null
              ? "Choose documents before asking."
              : "Ask in the scope shown above…"
          }
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={onSendKeyDown}
        />
        <button
          type="button"
          className="ws-button-primary ws-ask-button"
          disabled={!canSend || sendBusy}
          aria-disabled={!canSend || sendBusy ? "true" : undefined}
          aria-describedby={askDescriptionId}
          onClick={onSend}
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
          onClick={(event) => onOpenScope(event.currentTarget)}
        >
          Choose documents
        </button>
        <p id={askDescriptionId} className="ws-ask-desc">{askDescription}</p>
      </div>
    </div>
  );
}
