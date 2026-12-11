import { z } from "zod";
import type { ConversationDetail } from "@rag/shared";

/**
 * The single history entry owned while the Source Inspector is open.
 *
 * history.state carries opaque ids only — never a quote, filename, scope,
 * draft, or page text. Anything else fails the strict parse and is treated
 * as not-our entry. Reopening (Forward) always re-fetches and re-resolves
 * these ids against authoritative conversation detail.
 */
const markerSchema = z.number().int().min(1).max(8);

export const InspectorHistoryRecordSchema = z
  .object({
    conversationId: z.string().uuid(),
    clientTurnKey: z.string().uuid(),
    marker: markerSchema,
    opposingClientTurnKey: z.string().uuid().optional(),
    opposingMarker: markerSchema.optional(),
    selectedMarker: markerSchema.optional(),
    generation: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((record, ctx) => {
    const hasKey = record.opposingClientTurnKey !== undefined;
    const hasMarker = record.opposingMarker !== undefined;
    if (hasKey !== hasMarker) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "opposingClientTurnKey and opposingMarker must appear together",
      });
    }
  });

export type InspectorHistoryRecord = z.infer<typeof InspectorHistoryRecordSchema>;

/** Selection-shaped ids the inspector renders from (mirrors InspectorSelection). */
export type InspectorHistorySelection = {
  clientTurnKey: string;
  marker: number;
  opposingClientTurnKey?: string;
  opposingMarker?: number;
  selectedMarker?: number;
};

/** Minimal structural History surface so decisions stay testable without a DOM. */
export type InspectorHistoryLike = {
  readonly state: unknown;
  pushState(data: unknown, unused: string, url?: string | URL | null): void;
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
};

/** Nested so Next's own history.state keys (router tree, scroll) stay intact. */
export const INSPECTOR_HISTORY_KEY = "ragWhyInspector";

function plainHistoryState(state: unknown): Record<string, unknown> {
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    return {};
  }
  return state as Record<string, unknown>;
}

export function parseInspectorHistoryState(state: unknown): InspectorHistoryRecord | null {
  const nested = InspectorHistoryRecordSchema.safeParse(plainHistoryState(state)[INSPECTOR_HISTORY_KEY]);
  return nested.success ? nested.data : null;
}

/**
 * Copy of `state` with the inspector payload set or removed.
 * Returns null when nothing besides our payload was there.
 */
export function embedInspectorHistory(
  state: unknown,
  record: InspectorHistoryRecord | null,
): unknown {
  const { [INSPECTOR_HISTORY_KEY]: _inspector, ...next } = plainHistoryState(state);
  if (record === null) {
    return Object.keys(next).length === 0 ? null : next;
  }
  next[INSPECTOR_HISTORY_KEY] = record;
  return next;
}

export function buildInspectorHistoryRecord(input: {
  conversationId: string;
  selection: InspectorHistorySelection;
  generation: number;
}): InspectorHistoryRecord {
  const { selection } = input;
  const record: InspectorHistoryRecord = {
    conversationId: input.conversationId,
    clientTurnKey: selection.clientTurnKey,
    marker: selection.marker,
    generation: input.generation,
  };
  if (selection.opposingClientTurnKey !== undefined) {
    record.opposingClientTurnKey = selection.opposingClientTurnKey;
  }
  if (selection.opposingMarker !== undefined) {
    record.opposingMarker = selection.opposingMarker;
  }
  if (selection.selectedMarker !== undefined) {
    record.selectedMarker = selection.selectedMarker;
  }
  return record;
}

export function inspectorRecordsEqual(
  a: InspectorHistoryRecord,
  b: InspectorHistoryRecord,
): boolean {
  return (
    a.conversationId === b.conversationId &&
    a.clientTurnKey === b.clientTurnKey &&
    a.marker === b.marker &&
    a.opposingClientTurnKey === b.opposingClientTurnKey &&
    a.opposingMarker === b.opposingMarker &&
    a.selectedMarker === b.selectedMarker &&
    a.generation === b.generation
  );
}

export type InspectorHistoryWrite = "push" | "replace" | "none";

/**
 * Opening is the only push. While our entry is current, selection changes
 * (selectedMarker, switching citations) replace it instead of stacking, and
 * rewriting the identical record is a no-op.
 */
export function decideInspectorHistoryWrite(
  currentState: unknown,
  next: InspectorHistoryRecord,
): InspectorHistoryWrite {
  const current = parseInspectorHistoryState(currentState);
  if (current !== null && inspectorRecordsEqual(current, next)) {
    return "none";
  }
  return current !== null ? "replace" : "push";
}

export function applyInspectorHistoryWrite(
  history: InspectorHistoryLike,
  next: InspectorHistoryRecord,
  url: string,
): InspectorHistoryWrite {
  const decision = decideInspectorHistoryWrite(history.state, next);
  const embedded = embedInspectorHistory(history.state, next);
  if (decision === "push") {
    history.pushState(embedded, "", url);
  } else if (decision === "replace") {
    history.replaceState(embedded, "", url);
  }
  return decision;
}

/** Remove our payload from the current entry; ordinary entries are untouched. */
export function stripInspectorHistoryState(
  history: InspectorHistoryLike,
  url: string,
): boolean {
  if (!Object.hasOwn(plainHistoryState(history.state), INSPECTOR_HISTORY_KEY)) {
    return false;
  }
  history.replaceState(embedInspectorHistory(history.state, null), "", url);
  return true;
}

/**
 * Resolve a stored record against fresh authoritative detail. Both sides of
 * an opposing pair must resolve, and a stored selectedMarker must be one of
 * the resolved markers. Returns null when any identity is gone.
 */
export function resolveInspectorIdentity(
  record: InspectorHistoryRecord,
  detail: ConversationDetail,
): InspectorHistorySelection | null {
  if (detail.id !== record.conversationId) {
    return null;
  }
  const hasCitation = (clientTurnKey: string, marker: number): boolean =>
    detail.turns.some(
      (turn) =>
        turn.clientTurnKey === clientTurnKey &&
        turn.answer?.citations.some((citation) => citation.marker === marker) === true,
    );
  if (!hasCitation(record.clientTurnKey, record.marker)) {
    return null;
  }
  const resolvedMarkers = [record.marker];
  if (record.opposingClientTurnKey !== undefined && record.opposingMarker !== undefined) {
    if (!hasCitation(record.opposingClientTurnKey, record.opposingMarker)) {
      return null;
    }
    resolvedMarkers.push(record.opposingMarker);
  }
  if (
    record.selectedMarker !== undefined &&
    !resolvedMarkers.includes(record.selectedMarker)
  ) {
    return null;
  }
  const selection: InspectorHistorySelection = {
    clientTurnKey: record.clientTurnKey,
    marker: record.marker,
    selectedMarker: record.selectedMarker ?? record.marker,
  };
  if (record.opposingClientTurnKey !== undefined) {
    selection.opposingClientTurnKey = record.opposingClientTurnKey;
  }
  if (record.opposingMarker !== undefined) {
    selection.opposingMarker = record.opposingMarker;
  }
  return selection;
}

export type InspectorPopstateContext = {
  generation: number;
  conversationId: string | null;
  /** Record built from the currently open selection, or null when closed. */
  currentRecord: InspectorHistoryRecord | null;
  /** True between our requestClose history.back() and its popstate. */
  suppressNextPopstate: boolean;
};

export type InspectorPopstateDecision =
  | { kind: "ignore" }
  | { kind: "ordinary" }
  | { kind: "close" }
  | { kind: "strip" }
  | { kind: "reopen"; record: InspectorHistoryRecord };

export function classifyInspectorPopstate(
  state: unknown,
  context: InspectorPopstateContext,
): InspectorPopstateDecision {
  const record = parseInspectorHistoryState(state);
  if (record === null) {
    if (context.suppressNextPopstate) {
      return { kind: "ignore" };
    }
    // Landing off our entry while open is the user pressing Back.
    return context.currentRecord !== null ? { kind: "close" } : { kind: "ordinary" };
  }
  if (record.generation !== context.generation) {
    return { kind: "strip" };
  }
  if (record.conversationId !== context.conversationId) {
    return { kind: "strip" };
  }
  if (
    context.currentRecord !== null &&
    inspectorRecordsEqual(record, context.currentRecord)
  ) {
    return { kind: "ignore" };
  }
  return { kind: "reopen", record };
}
