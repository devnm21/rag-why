import {
  assertNever,
  type DocumentSummary,
  type UploadPreflightResponse,
} from "@rag/shared";

export type PreflightChoice =
  | { action: "update"; targetDocumentId: string | null }
  | { action: "keep-separate" }
  | { action: "cancel" };

export type PreflightPlan =
  | { kind: "new-document" }
  | { kind: "needs-choice"; matches: readonly DocumentSummary[] }
  | { kind: "needs-target"; matches: readonly DocumentSummary[] }
  | { kind: "update-version"; documentId: string }
  | { kind: "keep-separate" }
  | { kind: "cancelled" };

export function planPreflight(
  preflight: UploadPreflightResponse,
  choice: PreflightChoice | null,
): PreflightPlan {
  if (preflight.matches.length === 0) {
    return { kind: "new-document" };
  }
  if (choice === null) {
    return { kind: "needs-choice", matches: preflight.matches };
  }
  switch (choice.action) {
    case "cancel":
      return { kind: "cancelled" };
    case "keep-separate":
      return { kind: "keep-separate" };
    case "update": {
      const target = choice.targetDocumentId;
      if (
        target === null ||
        !preflight.matches.some((match) => match.id === target)
      ) {
        return { kind: "needs-target", matches: preflight.matches };
      }
      return { kind: "update-version", documentId: target };
    }
    default:
      return assertNever(choice);
  }
}

export function matchTargetLabel(document: DocumentSummary): string {
  const active = document.activeVersion;
  const latest = document.latestVersion;
  if (active?.status === "ready") {
    return `${document.title} · v${active.versionNumber}`;
  }
  if (latest) {
    return `${document.title} · v${latest.versionNumber}`;
  }
  return document.title;
}
