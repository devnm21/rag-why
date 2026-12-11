import { describe, expect, it } from "vitest";
import type {
  DocumentSummary,
  DocumentVersionSummary,
  UploadPreflightResponse,
} from "@rag/shared";
import {
  canRetryDocument,
  displayMessageForError,
  filePreparationState,
  filterDocumentsBySearch,
  isAskable,
  formatScopeLabel,
  initialWorkspaceState,
  matchTargetLabel,
  mergeDocumentLists,
  planPreflight,
  readyDocuments,
  removeDocument,
  resolveAcceptedVersion,
  toWorkspaceDocument,
  upsertDocument,
  workspaceReducer,
  type WorkspaceState,
} from "./workspace-model";

const ALPHA_ID = "00000000-0000-4000-8000-00000000000a";
const BETA_ID = "00000000-0000-4000-8000-00000000000b";
const GAMMA_ID = "00000000-0000-4000-8000-00000000000c";
const ALPHA_V1 = "00000000-0000-4000-8000-000000000011";
const ALPHA_V2 = "00000000-0000-4000-8000-000000000012";
const BETA_V1 = "00000000-0000-4000-8000-000000000021";
const GAMMA_V1 = "00000000-0000-4000-8000-000000000031";

function version(
  overrides: Partial<DocumentVersionSummary> = {},
): DocumentVersionSummary {
  return {
    id: ALPHA_V1,
    versionNumber: 1,
    status: "ready",
    ingestStage: "ready",
    sizeBytes: 1024,
    mimeType: "application/pdf",
    originalFilename: "alpha.pdf",
    pageCount: 12,
    failure: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    ...overrides,
  };
}

function summary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: ALPHA_ID,
    title: "Alpha Report",
    filenameStem: "alpha",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
    activeVersion: version(),
    latestVersion: version(),
    brief: {
      summary: "A summary.",
      docType: "Policy",
      statedEffectiveDate: "1 Jan 2026",
      starterQuestions: ["What is covered?"],
    },
    ...overrides,
  };
}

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

  it("row inspect sets only the inspected id, not selection, draft or surface", () => {
    const state = reduced(
      initialWorkspaceState,
      { type: "draft-changed", draft: "keep me" },
      { type: "inspect-document", documentId: BETA_ID },
    );
    expect(state.inspectedDocumentId).toBe(BETA_ID);
    expect(state.selectedDocumentIds).toEqual([]);
    expect(state.draft).toBe("keep me");
    expect(state.openSurface).toBe("none");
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

describe("resolveAcceptedVersion", () => {
  const readyV1 = version();

  it("stays preparing for a queued v2 while v1 remains askable", () => {
    const preparing = summary({
      activeVersion: readyV1,
      latestVersion: version({
        id: ALPHA_V2,
        versionNumber: 2,
        status: "queued",
        ingestStage: "queued",
        completedAt: null,
      }),
    });
    const mapped = toWorkspaceDocument(preparing);
    expect(isAskable(mapped)).toBe(true);
    expect(mapped.lifecycle).toBe("ready");
    expect(mapped.versionLabel).toBe("v1");
    expect(mapped.updateState).toBe("preparing");
    expect(resolveAcceptedVersion(preparing, ALPHA_V2)).toEqual({
      stage: "preparing",
      message: null,
    });
    expect(resolveAcceptedVersion(preparing, ALPHA_V1)).toEqual({
      stage: "ready",
      message: null,
    });
  });

  it("stays preparing while v2 is processing", () => {
    const processing = summary({
      activeVersion: readyV1,
      latestVersion: version({
        id: ALPHA_V2,
        versionNumber: 2,
        status: "processing",
        ingestStage: "chunking",
        completedAt: null,
      }),
    });
    expect(resolveAcceptedVersion(processing, ALPHA_V2)).toEqual({
      stage: "preparing",
      message: null,
    });
    expect(isAskable(toWorkspaceDocument(processing))).toBe(true);
  });

  it("reports v2 failed without treating the askable v1 as success", () => {
    const failed = summary({
      activeVersion: readyV1,
      latestVersion: version({
        id: ALPHA_V2,
        versionNumber: 2,
        status: "failed",
        failure: { message: "Processing failed", retryable: true },
      }),
    });
    const mapped = toWorkspaceDocument(failed);
    expect(isAskable(mapped)).toBe(true);
    expect(mapped.updateState).toBe("failed");
    expect(mapped.retryable).toBe(true);
    expect(resolveAcceptedVersion(failed, ALPHA_V2)).toEqual({
      stage: "failed",
      message: "Processing failed",
    });
  });

  it("reports ready only after the accepted v2 is active", () => {
    const activated = summary({
      activeVersion: version({ id: ALPHA_V2, versionNumber: 2, pageCount: 4 }),
      latestVersion: version({ id: ALPHA_V2, versionNumber: 2, pageCount: 4 }),
      brief: {
        summary: "Updated summary.",
        docType: "Policy",
        statedEffectiveDate: "2 Jan 2026",
        starterQuestions: ["What changed?"],
      },
    });
    const mapped = toWorkspaceDocument(activated);
    expect(isAskable(mapped)).toBe(true);
    expect(mapped.versionLabel).toBe("v2");
    expect(mapped.updateState).toBe("none");
    expect(mapped.brief?.summary).toBe("Updated summary.");
    expect(resolveAcceptedVersion(activated, ALPHA_V2)).toEqual({
      stage: "ready",
      message: null,
    });
    expect(resolveAcceptedVersion(activated, ALPHA_V1)).toBeNull();
  });

  it("does not fall back to another version when the accepted id is absent", () => {
    const preparing = summary({
      activeVersion: readyV1,
      latestVersion: version({
        id: ALPHA_V2,
        versionNumber: 2,
        status: "queued",
        ingestStage: "queued",
        completedAt: null,
      }),
    });
    expect(resolveAcceptedVersion(preparing, "00000000-0000-4000-8000-000000000099")).toBeNull();
  });

  it("keeps an activated v2 ready when a newer file is preparing", () => {
    const newer = summary({
      activeVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
      latestVersion: version({
        id: "00000000-0000-4000-8000-000000000013",
        versionNumber: 3,
        status: "processing",
        ingestStage: "extracting",
        completedAt: null,
      }),
    });
    expect(resolveAcceptedVersion(newer, ALPHA_V2)).toEqual({ stage: "ready", message: null });
    expect(resolveAcceptedVersion(newer, "00000000-0000-4000-8000-000000000013")).toEqual({
      stage: "preparing",
      message: null,
    });
    expect(toWorkspaceDocument(newer).versionLabel).toBe("v2");
    expect(toWorkspaceDocument(newer).updateState).toBe("preparing");
  });
});

describe("retry eligibility", () => {
  it("is latest failed and retryable only", () => {
    expect(
      canRetryDocument(
        summary({
          latestVersion: version({
            status: "failed",
            failure: { message: "boom", retryable: true },
          }),
        }),
      ),
    ).toBe(true);
    expect(
      canRetryDocument(
        summary({
          latestVersion: version({
            status: "failed",
            failure: { message: "boom", retryable: false },
          }),
        }),
      ),
    ).toBe(false);
    expect(canRetryDocument(summary())).toBe(false);
    expect(
      canRetryDocument(summary({ latestVersion: null, activeVersion: null, brief: null })),
    ).toBe(false);
  });
});

describe("error display copy", () => {
  it("maps the password code to the exact locked-PDF sentence", () => {
    expect(
      displayMessageForError("PDF_PASSWORD_PROTECTED", "PDF is password protected"),
    ).toBe("This PDF is password-protected. Choose an unlocked copy.");
  });

  it("surfaces the server message for other codes", () => {
    expect(displayMessageForError("PDF_CORRUPT", "PDF could not be parsed")).toBe(
      "PDF could not be parsed",
    );
    expect(displayMessageForError("FILE_TOO_LARGE", "File exceeds upload limit")).toBe(
      "File exceeds upload limit",
    );
  });
});

describe("planPreflight", () => {
  const matchAlpha = summary();
  const matchBeta = summary({ id: BETA_ID, title: "Beta Notes" });
  const base: Omit<UploadPreflightResponse, "matches"> = {
    filename: "alpha_v2.pdf",
    suggestedTitle: "Alpha V2",
    normalizedStem: "alpha",
    file: {
      kind: "pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      pageCount: 3,
    },
  };

  it("zero matches means a new upload", () => {
    expect(planPreflight({ ...base, matches: [] }, null)).toEqual({
      kind: "new-document",
    });
  });

  it("matches require an explicit choice", () => {
    const preflight = { ...base, matches: [matchAlpha] };
    expect(planPreflight(preflight, null).kind).toBe("needs-choice");
    expect(planPreflight(preflight, { action: "keep-separate" })).toEqual({
      kind: "keep-separate",
    });
  });

  it("cancel does not store", () => {
    const preflight = { ...base, matches: [matchAlpha] };
    expect(planPreflight(preflight, { action: "cancel" })).toEqual({
      kind: "cancelled",
    });
  });

  it("multiple matches require a chosen target id for Update", () => {
    const preflight = { ...base, matches: [matchAlpha, matchBeta] };
    expect(
      planPreflight(preflight, { action: "update", targetDocumentId: null }).kind,
    ).toBe("needs-target");
    expect(
      planPreflight(preflight, { action: "update", targetDocumentId: "missing" }).kind,
    ).toBe("needs-target");
    expect(
      planPreflight(preflight, { action: "update", targetDocumentId: BETA_ID }),
    ).toEqual({ kind: "update-version", documentId: BETA_ID });
  });

  it("labels match targets with title and active or latest version", () => {
    expect(matchTargetLabel(matchAlpha)).toBe("Alpha Report · v1");
    expect(
      matchTargetLabel(
        summary({
          activeVersion: null,
          latestVersion: version({
            id: ALPHA_V2,
            versionNumber: 2,
            status: "processing",
            ingestStage: "extracting",
            completedAt: null,
          }),
          brief: null,
        }),
      ),
    ).toBe("Alpha Report · v2");
  });
});

describe("mergeDocumentLists", () => {
  it("drops tombstoned ids so a late poll cannot restore a deleted document", () => {
    const current = [summary()];
    const incoming = [summary()];
    expect(mergeDocumentLists(current, incoming, new Set([ALPHA_ID]))).toEqual([]);
  });

  it("drops documents missing from the incoming list", () => {
    const current = [summary(), summary({ id: BETA_ID, title: "Beta Notes" })];
    const incoming = [summary()];
    expect(mergeDocumentLists(current, incoming, new Set())).toEqual(incoming);
  });

  it("ignores stale stages for the same version", () => {
    const currentDoc = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "processing",
        ingestStage: "embedding",
        completedAt: null,
      }),
    });
    const staleDoc = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "processing",
        ingestStage: "extracting",
        completedAt: null,
      }),
    });
    const merged = mergeDocumentLists([currentDoc], [staleDoc], new Set());
    expect(merged[0]?.latestVersion?.ingestStage).toBe("embedding");
  });

  it("does not move a version backward", () => {
    const currentDoc = summary({
      activeVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
      latestVersion: version({ id: ALPHA_V2, versionNumber: 2 }),
    });
    const staleDoc = summary();
    const merged = mergeDocumentLists([currentDoc], [staleDoc], new Set());
    expect(merged[0]?.latestVersion?.versionNumber).toBe(2);
  });

  it("accepts a newer stage", () => {
    const currentDoc = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "processing",
        ingestStage: "extracting",
        completedAt: null,
      }),
    });
    const newerDoc = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "processing",
        ingestStage: "chunking",
        completedAt: null,
      }),
    });
    const merged = mergeDocumentLists([currentDoc], [newerDoc], new Set());
    expect(merged[0]?.latestVersion?.ingestStage).toBe("chunking");
  });

  it("does not let a stale poll turn a ready version back into preparing", () => {
    const currentDoc = summary();
    const staleDoc = summary({
      activeVersion: version({ status: "queued", ingestStage: "queued", completedAt: null }),
      latestVersion: version({ status: "queued", ingestStage: "queued", completedAt: null }),
      brief: null,
    });
    const merged = mergeDocumentLists([currentDoc], [staleDoc], new Set());
    expect(merged[0]?.latestVersion?.status).toBe("ready");
  });

  it("keeps a locally newer snapshot when the poll is ignored for that id", () => {
    const currentDoc = summary({
      latestVersion: version({ status: "queued", ingestStage: "queued", completedAt: null, failure: null }),
    });
    const staleFailed = summary({
      latestVersion: version({
        status: "failed",
        failure: { message: "old failure", retryable: true },
      }),
      brief: null,
    });
    const merged = mergeDocumentLists([currentDoc], [staleFailed], new Set(), new Set([ALPHA_ID]));
    expect(merged[0]?.latestVersion?.status).toBe("queued");
  });
});

describe("upsert and remove", () => {
  it("upserts without resurrecting tombstoned ids", () => {
    const doc = summary();
    expect(upsertDocument([], doc, new Set())).toEqual([doc]);
    expect(upsertDocument([], doc, new Set([ALPHA_ID]))).toEqual([]);
    const replaced = upsertDocument([doc], summary({ title: "Alpha Report 2" }), new Set());
    expect(replaced[0]?.title).toBe("Alpha Report 2");
  });

  it("does not let a late upload response move a version backward", () => {
    const currentDoc = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "processing",
        ingestStage: "embedding",
        completedAt: null,
      }),
    });
    const lateAccepted = summary({
      activeVersion: null,
      brief: null,
      latestVersion: version({
        status: "queued",
        ingestStage: "queued",
        completedAt: null,
      }),
    });
    expect(upsertDocument([currentDoc], lateAccepted, new Set())[0]?.latestVersion?.status).toBe(
      "processing",
    );
  });

  it("delete success removes the id from the vault list", () => {
    const list = [summary(), summary({ id: BETA_ID, title: "Beta Notes" })];
    expect(removeDocument(list, ALPHA_ID)).toEqual([list[1]]);
  });
});
