import type { CitationSnapshot } from "@rag/shared";
import { formatSourceLocation, formatVersionLabel } from "./location";

export type ExcerptLabel = "Verbatim excerpt" | "Extracted text";

/** Pure display decisions for one source card. No fetching, no rendering. */
export type InspectorSourceView = {
  filename: string;
  versionLabel: string;
  locationLabel: string;
  excerptLabel: ExcerptLabel | null;
  showExcerpt: boolean;
  showOpenSource: boolean;
  showViewer: boolean;
  showDeleted: boolean;
  /** Exact-version file returned 404 for the currently selected version. */
  showExactSourceMissing: boolean;
  isPdf: boolean;
};

/**
 * Derive what a card may show. `missingVersionId` only applies when it is the
 * citation's own versionId, so a stale 404 for a previously selected version
 * can never hide the newly selected source.
 */
export function deriveInspectorView(
  citation: CitationSnapshot,
  options?: {
    currencyLabel?: string | undefined;
    missingVersionId?: string | null | undefined;
  },
): InspectorSourceView {
  const base = {
    filename: citation.filename,
    versionLabel: formatVersionLabel(citation.versionNumber, options?.currencyLabel),
    locationLabel: formatSourceLocation(citation.location),
    isPdf: citation.location.kind === "pdf",
  };

  if (citation.sourceDeleted) {
    return {
      ...base,
      excerptLabel: null,
      showExcerpt: false,
      showOpenSource: false,
      showViewer: false,
      showDeleted: true,
      showExactSourceMissing: false,
    };
  }

  if (options?.missingVersionId && options.missingVersionId === citation.versionId) {
    return {
      ...base,
      excerptLabel: null,
      showExcerpt: false,
      showOpenSource: false,
      showViewer: false,
      showDeleted: false,
      showExactSourceMissing: true,
    };
  }

  return {
    ...base,
    excerptLabel:
      citation.extractionSource === "vision_extracted" ? "Extracted text" : "Verbatim excerpt",
    showExcerpt: true,
    showOpenSource: true,
    showViewer: citation.location.kind === "pdf",
    showDeleted: false,
    showExactSourceMissing: false,
  };
}

/** @deprecated alias kept descriptive for callers. */
export const deriveSourceView = deriveInspectorView;

/**
 * Classify a pdf.js load failure without importing pdf.js (node-safe).
 *
 * pdfjs-dist 4.10.38 maps an HTTP 404 on the exact-version request to
 * `MissingPDFException` (see `createResponseStatusError` in the installed
 * build): it sets `name === "MissingPDFException"` and carries no `status`.
 * Errors crossing the worker boundary are restored by name (`wrapReason`
 * switches on `ex.name`), so the name is the reliable discriminator on the
 * main thread too. Any other HTTP status becomes
 * `UnexpectedResponseException` with a `status` property.
 *
 * Only the exact-version 404 mapping is exact-source missing; every other
 * failure is preview unavailable (quote stays).
 */
export function classifyPdfLoadError(error: unknown): "exact-missing" | "preview-unavailable" {
  if (error !== null && typeof error === "object") {
    if ("name" in error && error.name === "MissingPDFException") return "exact-missing";
    if ("status" in error) {
      const status: unknown = error.status;
      if (status === 404) return "exact-missing";
    }
  }
  return "preview-unavailable";
}

export type InspectorLoadState = {
  versionId: string | null;
  generation: number;
  status: "idle" | "loading" | "ready" | "preview-unavailable" | "exact-missing";
};

export const initialLoadState: InspectorLoadState = {
  versionId: null,
  generation: 0,
  status: "idle",
};

export function startLoad(state: InspectorLoadState, versionId: string): InspectorLoadState {
  return { versionId, generation: state.generation + 1, status: "loading" };
}

export function isCurrentLoad(
  state: InspectorLoadState,
  versionId: string,
  generation: number,
): boolean {
  return state.versionId === versionId && state.generation === generation;
}

/**
 * Apply a load outcome only when it belongs to the current request. A slow
 * older load completing after a newer one started is ignored entirely.
 */
export function completeLoad(
  state: InspectorLoadState,
  versionId: string,
  generation: number,
  outcome: "ready" | "preview-unavailable" | "exact-missing",
): InspectorLoadState {
  if (!isCurrentLoad(state, versionId, generation)) return state;
  return { ...state, status: outcome };
}
