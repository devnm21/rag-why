import type { WorkspaceDocument } from "./workspace-model";

type BriefGridProps = {
  documents: readonly WorkspaceDocument[];
  onStarterQuestion: (documentId: string, question: string) => void;
};

export function BriefGrid({ documents, onStarterQuestion }: BriefGridProps) {
  return (
    <div className="ws-brief-grid">
      {documents.map((document) => {
        const brief = document.brief;
        if (!brief) return null;
        const meta = [brief.docType, brief.effectiveDate, brief.pageLabel].filter(
          (value): value is string => Boolean(value),
        );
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
            {document.updateState === "preparing" ? (
              <p className="ws-empty-text">
                A new file is preparing. Questions still use this version.
              </p>
            ) : null}
            {document.updateState === "failed" ? (
              <p className="ws-empty-text">
                The new file failed. Questions still use this version.
              </p>
            ) : null}
            <p className="ws-brief-summary">{brief.summary}</p>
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
          </article>
        );
      })}
    </div>
  );
}
