import {
  assertNever,
  type DocumentSummary,
  type DocumentVersionStatus,
  type IngestStage,
  type UploadPreflightResponse,
} from "@rag/shared";

export type ReadyBriefContent = {
  docType: string | null;
  effectiveDate: string | null;
  pageLabel: string | null;
  summary: string;
  starterQuestions: readonly string[];
};

export type DocumentLifecycle = "preparing" | "ready" | "failed";

/** A newer file than the active ready version. The active file stays usable. */
export type UpdateState = "none" | "preparing" | "failed";

export type FilePreparationState = "preparing" | "ready" | "failed";

export type AcceptedVersionOutcome = { stage: FilePreparationState; message: string | null };

export type WorkspaceDocument = {
  id: string;
  name: string;
  /** Active version id from the live catalog, when known. For citation currency. */
  activeVersionId: string | null;
  /** Active version only, for example "v2". Null when the active version is not ready. */
  versionLabel: string | null;
  /** Present only for the active ready version. Null hides the brief card and the scope checkbox. */
  brief: ReadyBriefContent | null;
  /** Status of the askable file, or of the only file when nothing is askable yet. */
  lifecycle: DocumentLifecycle;
  /** Present when a replacement is in flight or failed and the active file is still ready. */
  updateState: UpdateState;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  retryable: boolean;
  failureMessage: string | null;
};

export type WorkspaceShellProps = {
  email: string | null;
  initialTheme: "light" | "dark";
  /** Conversation id from the URL search param only; null when absent or invalid. */
  initialConversationId?: string | null;
};

export type OpenSurface = "none" | "vault" | "scope" | "brief" | "delete";

export type WorkspaceState = {
  searchQuery: string;
  openSurface: OpenSurface;
  inspectedDocumentId: string | null;
  draft: string;
  selectedDocumentIds: readonly string[];
  /** Selected ids dropped because they vanished or stopped being askable. Blocks send until reviewed. */
  selectionReviewIds: readonly string[];
  centerScrollTop: number;
};

export const initialWorkspaceState: WorkspaceState = {
  searchQuery: "",
  openSurface: "none",
  inspectedDocumentId: null,
  draft: "",
  selectedDocumentIds: [],
  selectionReviewIds: [],
  centerScrollTop: 0,
};

export type WorkspaceAction =
  | { type: "search-changed"; query: string }
  | { type: "open-surface"; surface: Exclude<OpenSurface, "none"> }
  | { type: "close-surface" }
  | { type: "inspect-document"; documentId: string }
  | { type: "inspect-brief"; documentId: string }
  | { type: "delete-document"; documentId: string }
  | { type: "document-removed"; documentId: string }
  | {
      type: "documents-synced";
      presentIds: readonly string[];
      askableIds: readonly string[];
    }
  | { type: "draft-changed"; draft: string }
  | { type: "starter-question-selected"; documentId: string; question: string }
  | { type: "toggle-document-selected"; documentId: string }
  | { type: "selection-review-dismissed" }
  | { type: "new-chat" }
  | { type: "center-scroll-saved"; scrollTop: number };

export function workspaceReducer(
  state: WorkspaceState,
  action: WorkspaceAction,
): WorkspaceState {
  switch (action.type) {
    case "search-changed":
      return { ...state, searchQuery: action.query };
    case "open-surface":
      return { ...state, openSurface: action.surface };
    case "close-surface":
      return { ...state, openSurface: "none" };
    case "inspect-document":
      return { ...state, inspectedDocumentId: action.documentId };
    case "inspect-brief":
      return {
        ...state,
        inspectedDocumentId: action.documentId,
        openSurface: "brief",
      };
    case "delete-document":
      return { ...state, inspectedDocumentId: action.documentId, openSurface: "delete" };
    case "document-removed": {
      const wasInspected = state.inspectedDocumentId === action.documentId;
      const wasSelected = state.selectedDocumentIds.includes(action.documentId);
      return {
        ...state,
        selectedDocumentIds: state.selectedDocumentIds.filter(
          (id) => id !== action.documentId,
        ),
        selectionReviewIds: wasSelected
          ? [...state.selectionReviewIds, action.documentId]
          : state.selectionReviewIds,
        inspectedDocumentId: wasInspected ? null : state.inspectedDocumentId,
        openSurface:
          wasInspected && state.openSurface === "brief"
            ? "none"
            : state.openSurface === "delete"
              ? "none"
              : state.openSurface,
      };
    }
    case "documents-synced": {
      const askable = new Set(action.askableIds);
      const present = new Set(action.presentIds);
      const inspectedGone =
        state.inspectedDocumentId !== null && !present.has(state.inspectedDocumentId);
      const dropped = state.selectedDocumentIds.filter((id) => !askable.has(id));
      const alreadyFlagged = new Set(state.selectionReviewIds);
      const newReviewIds = dropped.filter((id) => !alreadyFlagged.has(id));
      return {
        ...state,
        selectedDocumentIds: state.selectedDocumentIds.filter((id) => askable.has(id)),
        selectionReviewIds:
          newReviewIds.length > 0
            ? [...state.selectionReviewIds, ...newReviewIds]
            : state.selectionReviewIds,
        inspectedDocumentId: inspectedGone ? null : state.inspectedDocumentId,
        openSurface:
          inspectedGone && state.openSurface === "brief" ? "none" : state.openSurface,
      };
    }
    case "draft-changed":
      return { ...state, draft: action.draft };
    case "starter-question-selected":
      return {
        ...state,
        draft: action.question,
        selectedDocumentIds: [action.documentId],
        selectionReviewIds: [],
        openSurface: "none",
      };
    case "toggle-document-selected":
      return {
        ...state,
        selectedDocumentIds: state.selectedDocumentIds.includes(action.documentId)
          ? state.selectedDocumentIds.filter((id) => id !== action.documentId)
          : [...state.selectedDocumentIds, action.documentId],
      };
    case "selection-review-dismissed":
      return { ...state, selectionReviewIds: [] };
    case "new-chat":
      return { ...state, draft: "", selectedDocumentIds: [], selectionReviewIds: [] };
    case "center-scroll-saved":
      return { ...state, centerScrollTop: action.scrollTop };
    default:
      return assertNever(action);
  }
}

export function filterDocumentsBySearch(
  documents: readonly WorkspaceDocument[],
  searchQuery: string,
): readonly WorkspaceDocument[] {
  const query = searchQuery.toLowerCase();
  if (query === "") {
    return documents;
  }
  return documents.filter((document) =>
    document.name.toLowerCase().includes(query),
  );
}

export function isAskable(document: WorkspaceDocument): boolean {
  return document.brief !== null;
}

export function readyDocuments(
  documents: readonly WorkspaceDocument[],
): readonly WorkspaceDocument[] {
  return documents.filter(isAskable);
}

export function formatScopeLabel(
  documents: readonly WorkspaceDocument[],
  selectedDocumentIds: readonly string[],
): { text: string; countLabel: string | null } {
  const askable = readyDocuments(documents);
  const selected = new Set(selectedDocumentIds);
  const matched = askable.filter((document) => selected.has(document.id));
  if (matched.length === 0) {
    return { text: "No documents selected", countLabel: null };
  }
  return {
    text: matched
      .map((document) => `${document.name} ${document.versionLabel ?? ""}`.trim())
      .join(" · "),
    countLabel: `(${matched.length} of ${askable.length})`,
  };
}

function lifecycleForStatus(status: DocumentVersionStatus): DocumentLifecycle {
  switch (status) {
    case "queued":
    case "processing":
      return "preparing";
    case "ready":
      return "ready";
    case "failed":
      return "failed";
    case "superseded":
      return "preparing";
    default:
      return assertNever(status);
  }
}

export function canRetryDocument(document: DocumentSummary): boolean {
  const latest = document.latestVersion;
  return latest?.status === "failed" && latest.failure?.retryable === true;
}

export function formatPageLabel(pageCount: number | null): string | null {
  if (pageCount == null) {
    return null;
  }
  return pageCount === 1 ? "1 page" : `${pageCount} pages`;
}

/** Status of one version id: latest when it matches, otherwise active. Null if that id is absent. */
export function resolveAcceptedVersion(
  document: DocumentSummary,
  versionId: string,
): AcceptedVersionOutcome | null {
  const latest = document.latestVersion;
  const active = document.activeVersion;
  const version = latest?.id === versionId ? latest : active?.id === versionId ? active : null;
  if (!version) {
    return null;
  }
  if (version.status === "failed") {
    return {
      stage: "failed",
      message: version.failure?.message ?? "This file could not be prepared.",
    };
  }
  if (version.status === "ready") {
    return { stage: "ready", message: null };
  }
  return { stage: "preparing", message: null };
}

export function filePreparationState(document: DocumentSummary): FilePreparationState {
  const latestId = document.latestVersion?.id;
  if (!latestId) {
    return "preparing";
  }
  return resolveAcceptedVersion(document, latestId)?.stage ?? "preparing";
}

function updateStateFor(
  active: DocumentSummary["activeVersion"],
  latest: DocumentSummary["latestVersion"],
): UpdateState {
  if (!active || active.status !== "ready" || !latest || latest.id === active.id) {
    return "none";
  }
  if (latest.status === "queued" || latest.status === "processing") {
    return "preparing";
  }
  if (latest.status === "failed") {
    return "failed";
  }
  return "none";
}

export function toWorkspaceDocument(document: DocumentSummary): WorkspaceDocument {
  const active = document.activeVersion;
  const activeReady = active?.status === "ready";
  const brief = document.brief;
  const askableBrief: ReadyBriefContent | null =
    activeReady &&
    brief !== null &&
    brief.summary.trim() !== "" &&
    brief.docType.trim() !== "" &&
    brief.starterQuestions.length > 0
      ? {
          docType: brief.docType,
          effectiveDate: brief.statedEffectiveDate,
          pageLabel: formatPageLabel(active?.pageCount ?? null),
          summary: brief.summary,
          starterQuestions: brief.starterQuestions,
        }
      : null;

  const latest = document.latestVersion;
  const updateState = updateStateFor(active, latest);
  let lifecycle: DocumentLifecycle;
  if (askableBrief) {
    lifecycle = "ready";
  } else if (latest) {
    lifecycle =
      latest.status === "superseded" && active
        ? lifecycleForStatus(active.status)
        : lifecycleForStatus(latest.status);
  } else if (active) {
    lifecycle = lifecycleForStatus(active.status);
  } else {
    lifecycle = "preparing";
  }

  return {
    id: document.id,
    name: document.title,
    activeVersionId: active?.id ?? null,
    versionLabel: askableBrief && active ? `v${active.versionNumber}` : null,
    brief: askableBrief,
    lifecycle,
    updateState,
    latestVersionId: latest?.id ?? null,
    latestVersionNumber: latest?.versionNumber ?? null,
    retryable: canRetryDocument(document),
    failureMessage:
      latest?.status === "failed" && latest.failure ? latest.failure.message : null,
  };
}

export function displayMessageForError(code: string, serverMessage: string): string {
  if (code === "PDF_PASSWORD_PROTECTED") {
    return "This PDF is password-protected. Choose an unlocked copy.";
  }
  return serverMessage;
}

function stageRank(stage: IngestStage): number {
  switch (stage) {
    case "queued":
      return 0;
    case "extracting":
      return 1;
    case "chunking":
      return 2;
    case "embedding":
      return 3;
    case "briefing":
      return 4;
    case "ready":
      return 5;
    default:
      return assertNever(stage);
  }
}

function isStaleIncoming(current: DocumentSummary, incoming: DocumentSummary): boolean {
  const currentLatest = current.latestVersion;
  const incomingLatest = incoming.latestVersion;
  if (
    currentLatest &&
    incomingLatest &&
    incomingLatest.versionNumber < currentLatest.versionNumber
  ) {
    return true;
  }
  const currentActive = current.activeVersion;
  const incomingActive = incoming.activeVersion;
  if (
    currentActive &&
    incomingActive &&
    incomingActive.versionNumber < currentActive.versionNumber
  ) {
    return true;
  }
  if (currentLatest && incomingLatest && currentLatest.id === incomingLatest.id) {
    if (currentLatest.status === "ready" && incomingLatest.status !== "ready") {
      return true;
    }
    if (currentLatest.status === "processing" && incomingLatest.status === "queued") {
      return true;
    }
    if (
      currentLatest.status === incomingLatest.status &&
      (incomingLatest.status === "queued" || incomingLatest.status === "processing") &&
      stageRank(incomingLatest.ingestStage) < stageRank(currentLatest.ingestStage)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Merge a freshly fetched list into the current one: tombstoned ids never
 * come back, documents missing from the fetch are gone, and a stale fetch
 * cannot move a version backward or replace a newer stage with an older one.
 */
export function mergeDocumentLists(
  current: readonly DocumentSummary[],
  incoming: readonly DocumentSummary[],
  tombstonedIds: ReadonlySet<string>,
  ignoreIds: ReadonlySet<string> = new Set(),
): readonly DocumentSummary[] {
  const currentById = new Map(current.map((document) => [document.id, document]));
  const merged: DocumentSummary[] = [];
  for (const next of incoming) {
    if (tombstonedIds.has(next.id)) {
      continue;
    }
    const existing = currentById.get(next.id);
    if (ignoreIds.has(next.id) && existing) {
      merged.push(existing);
      continue;
    }
    merged.push(existing && isStaleIncoming(existing, next) ? existing : next);
  }
  return merged;
}

export function upsertDocument(
  current: readonly DocumentSummary[],
  incoming: DocumentSummary,
  tombstonedIds: ReadonlySet<string>,
): readonly DocumentSummary[] {
  if (tombstonedIds.has(incoming.id)) {
    return current;
  }
  const index = current.findIndex((document) => document.id === incoming.id);
  if (index === -1) {
    return [...current, incoming];
  }
  const existing = current[index];
  if (existing && isStaleIncoming(existing, incoming)) {
    return current;
  }
  return current.map((document) => (document.id === incoming.id ? incoming : document));
}

export function removeDocument(
  current: readonly DocumentSummary[],
  documentId: string,
): readonly DocumentSummary[] {
  return current.filter((document) => document.id !== documentId);
}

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
