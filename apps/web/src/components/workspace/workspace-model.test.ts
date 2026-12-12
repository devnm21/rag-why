import { describe, expect, it } from "vitest";
import {
  filePreparationState,
  filterDocumentsBySearch,
  formatScopeLabel,
  initialWorkspaceState,
  readyDocuments,
  resolveAcceptedVersion,
  toWorkspaceDocument,
  workspaceReducer,
  type WorkspaceState,
} from "./workspace-model";
import {
  ALPHA_ID,
  BETA_ID,
  GAMMA_ID,
  ALPHA_V2,
  BETA_V1,
  GAMMA_V1,
  version,
  summary,
} from "./workspace-model.fixtures";

const alpha = toWorkspaceDocument(summary());
const beta = toWorkspaceDocument(
  summary({
    id: BETA_ID,
    title: "Beta Notes",
    filenameStem: "beta",
    activeVersion: version({ id: BETA_V1, originalFilename: "beta.pdf" }),
    latestVersion: version({ id: BETA_V1, originalFilename: "beta.pdf" }),
  }),
);
const gammaPreparing = toWorkspaceDocument(
  summary({
    id: GAMMA_ID,
    title: "Gamma Draft",
    filenameStem: "gamma",
    activeVersion: null,
    latestVersion: version({
      id: GAMMA_V1,
      status: "processing",
      ingestStage: "extracting",
      completedAt: null,
    }),
    brief: null,
  }),
);
const documents = [alpha, beta, gammaPreparing];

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
      selectionReviewIds: [],
      centerScrollTop: 0,
    });
  });

  it("search filters by name case-insensitively and does not change selection", () => {
    const state = reduced(initialWorkspaceState, {
      type: "toggle-document-selected",
      documentId: ALPHA_ID,
    });
    const searched = workspaceReducer(state, {
      type: "search-changed",
      query: "beta",
    });
    expect(searched.searchQuery).toBe("beta");
    expect(searched.selectedDocumentIds).toEqual([ALPHA_ID]);
    expect(filterDocumentsBySearch(documents, "BETA")).toEqual([beta]);
    expect(filterDocumentsBySearch(documents, "")).toEqual(documents);
  });

  it("inspect brief opens the brief surface without changing scope or draft", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "keep me" },
      { type: "inspect-brief", documentId: ALPHA_ID },
    );
    expect(state.openSurface).toBe("brief");
    expect(state.inspectedDocumentId).toBe(ALPHA_ID);
    expect(state.selectedDocumentIds).toEqual([]);
    expect(state.draft).toBe("keep me");
  });

  it("starter question replaces draft and selection with that document only and closes overlays", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "toggle-document-selected", documentId: ALPHA_ID },
      { type: "toggle-document-selected", documentId: BETA_ID },
      { type: "open-surface", surface: "scope" },
      {
        type: "starter-question-selected",
        documentId: BETA_ID,
        question: "What is covered?",
      },
    );
    expect(state.draft).toBe("What is covered?");
    expect(state.selectedDocumentIds).toEqual([BETA_ID]);
    expect(state.openSurface).toBe("none");
  });

  it("restores a cleared draft on send rejection without overwriting newer typing", () => {
    const restored = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "" },
      { type: "draft-restored", draft: "Original question?" },
    );
    expect(restored.draft).toBe("Original question?");

    const preserved = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "New typing" },
      { type: "draft-restored", draft: "Original question?" },
    );
    expect(preserved.draft).toBe("New typing");
  });

  it("new chat clears draft and selection and keeps the query and scroll", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "search-changed", query: "alpha" },
      { type: "center-scroll-saved", scrollTop: 120 },
      { type: "draft-changed", draft: "hello" },
      { type: "toggle-document-selected", documentId: ALPHA_ID },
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
      documentId: ALPHA_ID,
    });
    expect(toggled.selectedDocumentIds).toEqual([ALPHA_ID]);
    const again = workspaceReducer(toggled, {
      type: "toggle-document-selected",
      documentId: ALPHA_ID,
    });
    expect(again.selectedDocumentIds).toEqual([]);
  });

  it("preparing-only documents are omitted from scope checkboxes", () => {
    expect(readyDocuments(documents)).toEqual([alpha, beta]);
    expect(gammaPreparing.brief).toBeNull();
    expect(gammaPreparing.lifecycle).toBe("preparing");
    expect(gammaPreparing.versionLabel).toBeNull();
  });

  it("opening one surface replaces the previous and closing returns to none", () => {
    const scoped = workspaceReducer(initialWorkspaceState, {
      type: "open-surface",
      surface: "vault",
    });
    expect(scoped.openSurface).toBe("vault");
    const briefOpen = workspaceReducer(scoped, {
      type: "inspect-brief",
      documentId: ALPHA_ID,
    });
    expect(briefOpen.openSurface).toBe("brief");
    expect(workspaceReducer(briefOpen, { type: "close-surface" }).openSurface).toBe("none");
  });

  it("documents-synced drops ids that are gone or no longer askable, keeping draft and search", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "search-changed", query: "alp" },
      { type: "draft-changed", draft: "keep me" },
      { type: "toggle-document-selected", documentId: ALPHA_ID },
      { type: "toggle-document-selected", documentId: GAMMA_ID },
      { type: "inspect-brief", documentId: GAMMA_ID },
    );
    const synced = workspaceReducer(state, {
      type: "documents-synced",
      presentIds: [ALPHA_ID, GAMMA_ID],
      askableIds: [ALPHA_ID],
    });
    expect(synced.selectedDocumentIds).toEqual([ALPHA_ID]);
    expect(synced.inspectedDocumentId).toBe(GAMMA_ID);
    expect(synced.draft).toBe("keep me");
    expect(synced.searchQuery).toBe("alp");

    const gone = workspaceReducer(state, {
      type: "documents-synced",
      presentIds: [ALPHA_ID],
      askableIds: [ALPHA_ID],
    });
    expect(gone.inspectedDocumentId).toBeNull();
    expect(gone.openSurface).toBe("none");
  });

  it("documents-synced flags dropped selections for review and dismissal clears it", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "toggle-document-selected", documentId: ALPHA_ID },
      { type: "toggle-document-selected", documentId: BETA_ID },
    );
    const synced = workspaceReducer(state, {
      type: "documents-synced",
      presentIds: [ALPHA_ID],
      askableIds: [ALPHA_ID],
    });
    expect(synced.selectedDocumentIds).toEqual([ALPHA_ID]);
    expect(synced.selectionReviewIds).toEqual([BETA_ID]);
    const dismissed = workspaceReducer(synced, { type: "selection-review-dismissed" });
    expect(dismissed.selectionReviewIds).toEqual([]);
    expect(dismissed.selectedDocumentIds).toEqual([ALPHA_ID]);
  });

  it("new chat clears a pending selection review with draft and selection", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "toggle-document-selected", documentId: BETA_ID },
      {
        type: "documents-synced",
        presentIds: [ALPHA_ID],
        askableIds: [ALPHA_ID],
      },
      { type: "draft-changed", draft: "hello" },
      { type: "new-chat" },
    );
    expect(state.selectionReviewIds).toEqual([]);
    expect(state.draft).toBe("");
    expect(state.selectedDocumentIds).toEqual([]);
  });

  it("document-removed clears selection and inspection for that id only", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "toggle-document-selected", documentId: ALPHA_ID },
      { type: "toggle-document-selected", documentId: BETA_ID },
      { type: "inspect-brief", documentId: ALPHA_ID },
    );
    const removed = workspaceReducer(state, {
      type: "document-removed",
      documentId: ALPHA_ID,
    });
    expect(removed.selectedDocumentIds).toEqual([BETA_ID]);
    expect(removed.inspectedDocumentId).toBeNull();
    expect(removed.openSurface).toBe("none");
  });
});

describe("formatScopeLabel", () => {
  it("labels an empty selection without a count", () => {
    expect(formatScopeLabel(documents, [])).toEqual({
      text: "No documents selected",
      countLabel: null,
    });
  });

  it("uses only askable documents and counts them", () => {
    expect(formatScopeLabel(documents, [BETA_ID, ALPHA_ID])).toEqual({
      text: "Alpha Report v1 · Beta Notes v1",
      countLabel: "(2 of 2)",
    });
  });

  it("omits unknown and non-askable selected ids", () => {
    expect(formatScopeLabel(documents, [ALPHA_ID, "missing", GAMMA_ID])).toEqual({
      text: "Alpha Report v1",
      countLabel: "(1 of 2)",
    });
    expect(formatScopeLabel(documents, ["missing"])).toEqual({
      text: "No documents selected",
      countLabel: null,
    });
  });
});

describe("toWorkspaceDocument", () => {
  it("maps an askable document to an active-only version label and brief fields", () => {
    expect(alpha.versionLabel).toBe("v1");
    expect(alpha.brief).toEqual({
      docType: "Policy",
      effectiveDate: "1 Jan 2026",
      pageLabel: "12 pages",
      summary: "A summary.",
      starterQuestions: ["What is covered?"],
    });
    expect(alpha.lifecycle).toBe("ready");
    expect(alpha.updateState).toBe("none");
  });

  it("keeps the active brief while a replacement is preparing or failed", () => {
    const preparing = toWorkspaceDocument(
      summary({
        latestVersion: version({
          id: ALPHA_V2,
          versionNumber: 2,
          status: "processing",
          ingestStage: "chunking",
          completedAt: null,
        }),
      }),
    );
    expect(preparing.versionLabel).toBe("v1");
    expect(preparing.brief?.summary).toBe("A summary.");
    expect(preparing.lifecycle).toBe("ready");
    expect(preparing.updateState).toBe("preparing");
    expect(filePreparationState(
      summary({
        latestVersion: version({
          id: ALPHA_V2,
          versionNumber: 2,
          status: "processing",
          ingestStage: "chunking",
          completedAt: null,
        }),
      }),
    )).toBe("preparing");

    const failed = toWorkspaceDocument(
      summary({
        latestVersion: version({
          id: ALPHA_V2,
          versionNumber: 2,
          status: "failed",
          failure: { message: "Processing failed", retryable: true },
        }),
      }),
    );
    expect(failed.versionLabel).toBe("v1");
    expect(failed.brief?.summary).toBe("A summary.");
    expect(failed.lifecycle).toBe("ready");
    expect(failed.updateState).toBe("failed");
    expect(failed.retryable).toBe(true);
    expect(failed.failureMessage).toBe("Processing failed");
    expect(filePreparationState(
      summary({
        latestVersion: version({
          id: ALPHA_V2,
          versionNumber: 2,
          status: "failed",
          failure: { message: "Processing failed", retryable: true },
        }),
      }),
    )).toBe("failed");
  });

  it("updates the label and brief when the replacement becomes the active ready version", () => {
    const swapped = toWorkspaceDocument(
      summary({
        activeVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
        latestVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
        brief: {
          summary: "New summary.",
          docType: "Policy",
          statedEffectiveDate: "2 Jan 2026",
          starterQuestions: ["What changed?"],
        },
      }),
    );
    expect(swapped.versionLabel).toBe("v2");
    expect(swapped.brief?.summary).toBe("New summary.");
    expect(swapped.brief?.effectiveDate).toBe("2 Jan 2026");
    expect(swapped.lifecycle).toBe("ready");
    expect(swapped.updateState).toBe("none");
    expect(swapped.brief?.pageLabel).toBe("12 pages");
    expect(resolveAcceptedVersion(summary({
      activeVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
      latestVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
    }), ALPHA_V2)).toEqual({ stage: "ready", message: null });
  });

  it("hides the brief when the active version is not ready even if a brief is present", () => {
    const mapped = toWorkspaceDocument(
      summary({
        activeVersion: version({ status: "processing", ingestStage: "briefing" }),
      }),
    );
    expect(mapped.brief).toBeNull();
    expect(mapped.versionLabel).toBeNull();
  });
});
