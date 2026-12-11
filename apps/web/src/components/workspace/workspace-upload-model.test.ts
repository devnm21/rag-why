import { describe, expect, it } from "vitest";
import type { UploadPreflightResponse } from "@rag/shared";
import {
  canRetryDocument,
  displayMessageForError,
  isAskable,
  matchTargetLabel,
  mergeDocumentLists,
  planPreflight,
  removeDocument,
  resolveAcceptedVersion,
  toWorkspaceDocument,
  upsertDocument,
} from "./workspace-model";
import {
  ALPHA_ID,
  BETA_ID,
  ALPHA_V1,
  ALPHA_V2,
  version,
  summary,
} from "./workspace-model.fixtures";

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
