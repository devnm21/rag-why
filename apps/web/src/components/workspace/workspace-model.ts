import { assertNever } from "@rag/shared";

export type ReadyBriefContent = {
  docType: string | null;
  effectiveDate: string | null;
  pageLabel: string | null;
  summary: string;
  starterQuestions: readonly string[];
};

export type WorkspaceDocument = {
  id: string;
  name: string;
  /** Active version only, for example "v2". */
  versionLabel: string;
  /** How many versions exist. Display only. */
  versionCount: number;
  /** Present only for the active ready version. Null hides the brief card and the scope checkbox. */
  brief: ReadyBriefContent | null;
};

export type WorkspaceShellProps = {
  email: string | null;
  initialTheme: "light" | "dark";
  documents: readonly WorkspaceDocument[];
};

export type OpenSurface = "none" | "vault" | "scope" | "brief";

export type WorkspaceState = {
  searchQuery: string;
  openSurface: OpenSurface;
  inspectedDocumentId: string | null;
  draft: string;
  selectedDocumentIds: readonly string[];
  centerScrollTop: number;
};

export const initialWorkspaceState: WorkspaceState = {
  searchQuery: "",
  openSurface: "none",
  inspectedDocumentId: null,
  draft: "",
  selectedDocumentIds: [],
  centerScrollTop: 0,
};

export type WorkspaceAction =
  | { type: "search-changed"; query: string }
  | { type: "open-surface"; surface: Exclude<OpenSurface, "none"> }
  | { type: "close-surface" }
  | { type: "inspect-document"; documentId: string }
  | { type: "inspect-brief"; documentId: string }
  | { type: "draft-changed"; draft: string }
  | { type: "starter-question-selected"; documentId: string; question: string }
  | { type: "toggle-document-selected"; documentId: string }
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
    case "draft-changed":
      return { ...state, draft: action.draft };
    case "starter-question-selected":
      return {
        ...state,
        draft: action.question,
        selectedDocumentIds: [action.documentId],
        openSurface: "none",
      };
    case "toggle-document-selected":
      return {
        ...state,
        selectedDocumentIds: state.selectedDocumentIds.includes(action.documentId)
          ? state.selectedDocumentIds.filter((id) => id !== action.documentId)
          : [...state.selectedDocumentIds, action.documentId],
      };
    case "new-chat":
      return { ...state, draft: "", selectedDocumentIds: [] };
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

export function readyDocuments(
  documents: readonly WorkspaceDocument[],
): readonly WorkspaceDocument[] {
  return documents.filter((document) => document.brief !== null);
}

export function formatScopeLabel(
  documents: readonly WorkspaceDocument[],
  selectedDocumentIds: readonly string[],
): { text: string; countLabel: string | null } {
  const selected = new Set(selectedDocumentIds);
  const matched = documents.filter((document) => selected.has(document.id));
  if (matched.length === 0) {
    return { text: "No documents selected", countLabel: null };
  }
  return {
    text: matched.map((document) => `${document.name} ${document.versionLabel}`).join(" · "),
    countLabel: `(${matched.length} of ${documents.length})`,
  };
}
