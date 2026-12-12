"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { Send } from "lucide-react";
import { composerMaxHeightPx, shouldSendOnKey } from "../../lib/chat/composer";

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
  onSend,
  onOpenScope,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Grow with content (typed, wrapped, or set programmatically such as a
  // starter question), shrink again when cleared, and stop at a
  // viewport-aware cap where the textarea scrolls internally.
  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.style.height = "auto";
    const maxHeight = composerMaxHeightPx(window.visualViewport?.height ?? window.innerHeight);
    const contentHeight = textarea.scrollHeight;
    textarea.style.height = `${Math.min(contentHeight, maxHeight)}px`;
    textarea.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [draft, resizeTextarea]);

  useEffect(() => {
    let width = textareaRef.current?.clientWidth;
    const textarea = textareaRef.current;
    const observer = new ResizeObserver(() => {
      const nextWidth = textarea?.clientWidth;
      if (nextWidth !== width) {
        width = nextWidth;
        resizeTextarea();
      }
    });
    if (textarea) observer.observe(textarea);
    window.addEventListener("resize", resizeTextarea);
    window.visualViewport?.addEventListener("resize", resizeTextarea);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resizeTextarea);
      window.visualViewport?.removeEventListener("resize", resizeTextarea);
    };
  }, [resizeTextarea]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Plain Enter inserts a newline (textarea default). Cmd/Ctrl+Enter
    // invokes the exact same onSend handler as the send button, and the
    // shared predicate keeps IME composition from ever submitting. The
    // handler itself guards on canSend/sendBusy, so disabled scope/busy
    // state is preserved.
    if (
      shouldSendOnKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        isComposing: event.nativeEvent.isComposing,
      })
    ) {
      event.preventDefault();
      onSend();
    }
  }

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
      <div className="ws-composer-box">
        <label htmlFor={draftId} className="sr-only">Question</label>
        <textarea
          ref={textareaRef}
          id={draftId}
          className="ws-input ws-composer-input"
          rows={1}
          placeholder={
            scopeCountLabel === null
              ? "Choose documents before asking."
              : "Ask in the scope shown above…"
          }
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          className="ws-button-primary ws-send-button"
          disabled={!canSend || sendBusy}
          aria-disabled={!canSend || sendBusy ? "true" : undefined}
          aria-label="Ask"
          aria-keyshortcuts="Meta+Enter Control+Enter"
          title="Ask (⌘/Ctrl + Enter)"
          aria-describedby={askDescriptionId}
          onClick={onSend}
        >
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
