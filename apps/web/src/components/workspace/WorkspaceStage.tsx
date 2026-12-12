import React from "react";
import { ChatThread, type ChatThreadProps } from "../chat/ChatThread";
import { BriefGrid } from "./BriefGrid";
import { UploadPanel, type UploadItem } from "./UploadPanel";
import type { CatalogState } from "./VaultPanel";
import type { PreflightChoice, WorkspaceDocument } from "./workspace-model";

type WorkspaceStageProps = {
  turns: ChatThreadProps["turns"];
  loadingConversation: boolean;
  threadError: string | null;
  storedScopeFor: ChatThreadProps["storedScopeFor"];
  composerSelectionIds: readonly string[];
  catalogState: CatalogState;
  isDesktop: boolean;
  loadError: string | null;
  readyDocuments: readonly WorkspaceDocument[];
  visibleBriefs: readonly WorkspaceDocument[];
  uploadItems: readonly UploadItem[];
  actionError: string | null;
  onResolveChoice: (item: UploadItem, choice: PreflightChoice) => void;
  onRetryLoad: () => void;
  onStarterQuestion: (documentId: string, question: string) => void;
  onCitationClick: ChatThreadProps["onCitationClick"];
  onInspectBoth: ChatThreadProps["onInspectBoth"];
  onRetry: ChatThreadProps["onRetry"];
  onCheckAgain: ChatThreadProps["onCheckAgain"];
};

export function WorkspaceStage({
  turns,
  loadingConversation,
  threadError,
  storedScopeFor,
  composerSelectionIds,
  catalogState,
  isDesktop,
  loadError,
  readyDocuments,
  visibleBriefs,
  uploadItems,
  actionError,
  onResolveChoice,
  onRetryLoad,
  onStarterQuestion,
  onCitationClick,
  onInspectBoth,
  onRetry,
  onCheckAgain,
}: WorkspaceStageProps) {
  const readyDocumentIds = readyDocuments.map((document) => document.id);
  return (
    <div className="ws-center-scroll">
      <h1 className="ws-page-title">
        {turns.length > 0 ? "Conversation" : "Document briefs"}
      </h1>
      <UploadPanel items={uploadItems} onResolveChoice={onResolveChoice} />
      {actionError ? (
        <p className="ws-doc-failure ws-action-error" role="alert">{actionError}</p>
      ) : null}
      {threadError ? (
        <p className="ws-doc-failure ws-action-error" role="alert">{threadError}</p>
      ) : null}
      {turns.length > 0 || loadingConversation ? (
        loadingConversation && turns.length === 0 ? (
          <p className="ws-empty-text" role="status">Loading conversation…</p>
        ) : (
          <ChatThread
            turns={turns}
            storedScopeFor={storedScopeFor}
            readyDocumentIds={readyDocumentIds}
            composerSelectionIds={composerSelectionIds}
            onCitationClick={onCitationClick}
            onInspectBoth={onInspectBoth}
            onRetry={onRetry}
            onCheckAgain={onCheckAgain}
          />
        )
      ) : catalogState === "loading" ? (
        // On desktop the always-visible vault already announces this
        // same catalog state; repeating it in the center is duplicate
        // status. Non-desktop viewports (vault behind a drawer) keep it.
        isDesktop ? null : (
          <p className="ws-empty-text" role="status">Loading documents…</p>
        )
      ) : catalogState === "error" ? (
        isDesktop ? null : (
          <div className="ws-empty ws-empty--orientation" role="alert">
            <p className="ws-empty-title">Documents could not be loaded.</p>
            <p className="ws-empty-text">{loadError ?? "Something went wrong."}</p>
            <button type="button" className="ws-button-secondary" onClick={onRetryLoad}>
              Try again
            </button>
          </div>
        )
      ) : readyDocuments.length === 0 ? (
        isDesktop ? null : (
          <div className="ws-empty ws-empty--orientation">
            <p className="ws-empty-title">No briefs yet.</p>
          </div>
        )
      ) : visibleBriefs.length === 0 ? (
        isDesktop ? null : (
          <p className="ws-empty-text">No documents match your search.</p>
        )
      ) : (
        <BriefGrid documents={visibleBriefs} onStarterQuestion={onStarterQuestion} />
      )}
    </div>
  );
}
