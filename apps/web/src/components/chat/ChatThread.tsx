"use client";

import React from "react";
import type { CitationSnapshot } from "@rag/shared";
import { formatSourceLocation } from "../../lib/inspector/location";
import { resolveRetryScope } from "../../lib/chat/composer";
import { extractConflictPair } from "../../lib/chat/conflict";
import type { ProgressStage } from "../../lib/chat/sse";
import type { ChatTurnView } from "../../lib/chat/turnView";
import { MessageMarkdown } from "./MessageMarkdown";

export type ChatThreadProps = {
  turns: readonly ChatTurnView[];
  storedScopeFor: (clientTurnKey: string) => readonly string[] | null;
  readyDocumentIds: readonly string[];
  composerSelectionIds: readonly string[];
  onCitationClick: (
    clientTurnKey: string,
    citation: CitationSnapshot,
    invoker: HTMLElement,
  ) => void;
  onInspectBoth: (
    clientTurnKey: string,
    left: CitationSnapshot,
    right: CitationSnapshot,
    invoker: HTMLElement,
  ) => void;
  onRetry: (turn: ChatTurnView, invoker: HTMLElement) => void;
  onCheckAgain: (clientTurnKey: string) => void;
};

const STAGE_LABELS: Record<ProgressStage, string> = {
  retrieving: "Retrieving evidence…",
  answering: "Answering…",
  checking: "Checking citations…",
};

function citationLine(citation: CitationSnapshot): string {
  const location = formatSourceLocation(citation.location);
  const base = `${citation.filename} · v${citation.versionNumber} · ${location}`;
  return citation.sourceDeleted ? `${base} · Source deleted` : base;
}

export function ChatThread({
  turns,
  storedScopeFor,
  readyDocumentIds,
  composerSelectionIds,
  onCitationClick,
  onInspectBoth,
  onRetry,
  onCheckAgain,
}: ChatThreadProps) {
  const activeTurn = turns.find(
    (turn) => turn.phase === "sending" || turn.phase === "in-progress",
  );
  const liveText =
    activeTurn?.phase === "sending"
      ? "Sending…"
      : activeTurn?.stage
        ? STAGE_LABELS[activeTurn.stage]
        : null;

  const handleInspectBothFor = (turn: ChatTurnView, invoker: HTMLElement) => {
    if (!turn.answer) {
      return;
    }
    const pair = extractConflictPair(turn, turn.answer.citations);
    if (pair === null) {
      return;
    }
    const left = turn.answer.citations.find((c) => c.marker === pair.left.marker);
    const right = turn.answer.citations.find((c) => c.marker === pair.right.marker);
    if (left && right) {
      onInspectBoth(turn.clientTurnKey, left, right, invoker);
    }
  };

  return (
    <div className="chat-thread">
      <p className="chat-live-region" aria-live="polite" role="status">
        {liveText ?? ""}
      </p>
      {turns.map((turn) => {
        if (turn.phase === "saved" && turn.answer) {
          const isAbstained = turn.answer.answerStatus === "abstained";
          const isConflict = turn.answer.answerStatus === "conflict_flagged";
          const pair = isConflict ? extractConflictPair(turn, turn.answer.citations) : null;
          const citations = isAbstained ? [] : turn.answer.citations;
          return (
            <article key={turn.clientTurnKey} className="chat-turn">
              <p className="chat-question">{turn.question}</p>
              <div
                className={`chat-assistant${
                  isAbstained ? " chat-assistant--abstained" : ""
                }${isConflict ? " chat-assistant--conflict" : ""}`}
              >
                {isAbstained ? (
                  <p className="chat-status-label">Not enough evidence</p>
                ) : null}
                {isConflict ? (
                  <p className="chat-status-label">Conflicting sources</p>
                ) : null}
                <MessageMarkdown
                  content={turn.answer.content}
                  citations={citations}
                  onCitationClick={(citation, invoker) =>
                    onCitationClick(turn.clientTurnKey, citation, invoker)
                  }
                />
                {isConflict && pair ? (
                  <div className="chat-turn-actions">
                    <button
                      type="button"
                      className="ws-button-secondary"
                      onClick={(event) => handleInspectBothFor(turn, event.currentTarget)}
                    >
                      Inspect both
                    </button>
                  </div>
                ) : null}
                {!isAbstained && turn.answer.citations.length > 0 ? (
                  <div className="chat-sources" aria-label="Sources used">
                    {turn.answer.citations.map((citation) => (
                      <button
                        key={citation.marker}
                        type="button"
                        className="chat-source-button"
                        aria-label={`Inspect source ${citation.marker}: ${citationLine(citation)}`}
                        onClick={(event) =>
                          onCitationClick(turn.clientTurnKey, citation, event.currentTarget)
                        }
                      >
                        <span className="chat-source-marker tabular-nums">[{citation.marker}]</span>{" "}
                        <span>{citationLine(citation)}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </article>
          );
        }

        if (turn.phase === "interrupted") {
          const decision = resolveRetryScope({
            storedScopeDocumentIds: storedScopeFor(turn.clientTurnKey),
            readyDocumentIds,
            composerSelectionIds,
          });
          const hint =
            decision.kind === "needs-selection"
              ? "Choose documents for the retry scope in the composer, then retry."
              : null;
          return (
            <article key={turn.clientTurnKey} className="chat-turn">
              <p className="chat-question">{turn.question}</p>
              <div className="chat-assistant chat-assistant--interrupted">
                <p className="chat-status-label">Answer interrupted</p>
                {hint ? <p className="chat-turn-hint">{hint}</p> : null}
                <div className="chat-turn-actions">
                  <button
                    type="button"
                    className="ws-button-secondary"
                    onClick={(event) => onRetry(turn, event.currentTarget)}
                  >
                    Retry question
                  </button>
                </div>
              </div>
            </article>
          );
        }

        if (turn.phase === "couldnt-check") {
          return (
            <article key={turn.clientTurnKey} className="chat-turn">
              <p className="chat-question">{turn.question}</p>
              <div className="chat-assistant chat-assistant--couldnt-check">
                <p className="chat-status-label">Couldn&apos;t check the answer</p>
                <div className="chat-turn-actions">
                  <button
                    type="button"
                    className="ws-button-secondary"
                    onClick={() => onCheckAgain(turn.clientTurnKey)}
                  >
                    Check again
                  </button>
                </div>
              </div>
            </article>
          );
        }

        if (turn.phase === "running") {
          return (
            <article key={turn.clientTurnKey} className="chat-turn">
              <p className="chat-question">{turn.question}</p>
              <div className="chat-assistant">
                <p className="chat-status-label">Checking for the answer…</p>
                <div className="chat-turn-actions">
                  <button
                    type="button"
                    className="ws-button-secondary"
                    onClick={() => onCheckAgain(turn.clientTurnKey)}
                  >
                    Check again
                  </button>
                </div>
              </div>
            </article>
          );
        }

        // sending / in-progress: the single live region above announces stage.
        return (
          <article key={turn.clientTurnKey} className="chat-turn">
            <p className="chat-question">{turn.question}</p>
            <div className="chat-assistant chat-assistant--pending">
              <p className="chat-status-label">Working on your question…</p>
            </div>
          </article>
        );
      })}
    </div>
  );
}
