import { describe, expect, it } from "vitest";
import {
  filterDocumentsBySearch,
  formatScopeLabel,
  initialWorkspaceState,
  readyDocuments,
  workspaceReducer,
  type WorkspaceDocument,
  type WorkspaceState,
} from "./workspace-model";

const brief = {
  docType: "Policy",
  effectiveDate: "1 Jan 2026",
  pageLabel: "12 pp.",
  summary: "A summary.",
  starterQuestions: ["What is covered?"],
};

const alpha: WorkspaceDocument = {
  id: "alpha",
  name: "Alpha Report",
  versionLabel: "v2",
  versionCount: 2,
  brief,
};
const beta: WorkspaceDocument = {
  id: "beta",
  name: "Beta Notes",
  versionLabel: "v1",
  versionCount: 1,
  brief,
};
const gamma: WorkspaceDocument = {
  id: "gamma",
  name: "Gamma Draft",
  versionLabel: "v3",
  versionCount: 3,
  brief: null,
};
const documents = [alpha, beta, gamma];

function reduced(
  state: WorkspaceState,
  ...actions: Parameters<typeof workspaceReducer>[1][]
): WorkspaceState {
  return actions.reduce(workspaceReducer, state);
}

describe("workspace reducer", () => {
  it("starts empty and unscoped", () => {
    expect(initialWorkspaceState).toEqual({
      searchQuery: "",
      openSurface: "none",
      inspectedDocumentId: null,
      draft: "",
      selectedDocumentIds: [],
      centerScrollTop: 0,
    });
  });

  it("search filters by name case-insensitively and does not change selection", () => {
    const state = reduced(initialWorkspaceState, {
      type: "toggle-document-selected",
      documentId: "alpha",
    });
    const searched = workspaceReducer(state, {
      type: "search-changed",
      query: "beta",
    });
    expect(searched.searchQuery).toBe("beta");
    expect(searched.selectedDocumentIds).toEqual(["alpha"]);
    expect(filterDocumentsBySearch(documents, "BETA")).toEqual([beta]);
    expect(filterDocumentsBySearch(documents, "")).toEqual(documents);
  });

  it("row inspect sets only the inspected id, not selection, draft or surface", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "keep me" },
      { type: "inspect-document", documentId: "beta" },
    );
    expect(state.inspectedDocumentId).toBe("beta");
    expect(state.selectedDocumentIds).toEqual([]);
    expect(state.draft).toBe("keep me");
    expect(state.openSurface).toBe("none");
  });

  it("inspect brief opens the brief surface without changing scope or draft", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "keep me" },
      { type: "inspect-brief", documentId: "alpha" },
    );
    expect(state.openSurface).toBe("brief");
    expect(state.inspectedDocumentId).toBe("alpha");
    expect(state.selectedDocumentIds).toEqual([]);
    expect(state.draft).toBe("keep me");
  });

  it("starter question replaces draft and selection with that document only and closes overlays", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "toggle-document-selected", documentId: "alpha" },
      { type: "toggle-document-selected", documentId: "beta" },
      { type: "open-surface", surface: "scope" },
      {
        type: "starter-question-selected",
        documentId: "beta",
        question: "What is covered?",
      },
    );
    expect(state.draft).toBe("What is covered?");
    expect(state.selectedDocumentIds).toEqual(["beta"]);
    expect(state.openSurface).toBe("none");
  });

  it("new chat clears draft and selection and keeps the query and scroll", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "search-changed", query: "alpha" },
      { type: "center-scroll-saved", scrollTop: 120 },
      { type: "draft-changed", draft: "hello" },
      { type: "toggle-document-selected", documentId: "alpha" },
      { type: "new-chat" },
    );
    expect(state.draft).toBe("");
    expect(state.selectedDocumentIds).toEqual([]);
    expect(state.searchQuery).toBe("alpha");
    expect(state.centerScrollTop).toBe(120);
  });

  it("scope toggles are explicit and do not expand to other ids", () => {
    const toggled = workspaceReducer(initialWorkspaceState, {
      type: "toggle-document-selected",
      documentId: "alpha",
    });
    expect(toggled.selectedDocumentIds).toEqual(["alpha"]);
    const again = workspaceReducer(toggled, {
      type: "toggle-document-selected",
      documentId: "alpha",
    });
    expect(again.selectedDocumentIds).toEqual([]);
  });

  it("ready documents are only those with a brief", () => {
    expect(readyDocuments(documents)).toEqual([alpha, beta]);
  });

  it("opening one surface replaces the previous and closing returns to none", () => {
    const scoped = workspaceReducer(initialWorkspaceState, {
      type: "open-surface",
      surface: "vault",
    });
    expect(scoped.openSurface).toBe("vault");
    const briefOpen = workspaceReducer(scoped, {
      type: "inspect-brief",
      documentId: "alpha",
    });
    expect(briefOpen.openSurface).toBe("brief");
    expect(workspaceReducer(briefOpen, { type: "close-surface" }).openSurface).toBe("none");
  });
});

describe("formatScopeLabel", () => {
  it("labels an empty selection without a count", () => {
    expect(formatScopeLabel(documents, [])).toEqual({
      text: "No documents selected",
      countLabel: null,
    });
  });

  it("labels a two-document selection in catalog order with a count", () => {
    expect(formatScopeLabel(documents, ["beta", "alpha"])).toEqual({
      text: "Alpha Report v2 · Beta Notes v1",
      countLabel: "(2 of 3)",
    });
  });

  it("omits unknown selected ids", () => {
    expect(formatScopeLabel(documents, ["alpha", "missing"])).toEqual({
      text: "Alpha Report v2",
      countLabel: "(1 of 3)",
    });
    expect(formatScopeLabel(documents, ["missing"])).toEqual({
      text: "No documents selected",
      countLabel: null,
    });
  });
});
