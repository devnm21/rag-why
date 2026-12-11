import type { ConversationDetail } from "@rag/shared";
import { useCallback, useEffect, useRef } from "react";
import {
  applyInspectorHistoryWrite,
  buildInspectorHistoryRecord,
  classifyInspectorPopstate,
  inspectorRecordsEqual,
  parseInspectorHistoryState,
  resolveInspectorIdentity,
  stripInspectorHistoryState,
  type InspectorHistoryRecord,
} from "../../lib/chat/inspectorHistory";
import type { InspectorSelection } from "./WorkspaceInspector";

export type InspectorHistoryDeps = {
  selection: InspectorSelection | null;
  conversationId: string | null;
  getConversation: (conversationId: string) => Promise<ConversationDetail>;
  /** Apply the fetched detail before the inspector paints. False means do not open. */
  onAdoptDetail: (detail: ConversationDetail) => boolean;
  handleUnauthorized: (error: unknown) => boolean;
  /** Base close: clear the selection, restore focus and center scroll. */
  onClose: () => void;
  onOpen: (selection: InspectorSelection) => void;
  invalidateRef?: { current: (() => void) | null } | undefined;
};

/**
 * Owns exactly one history entry while the inspector is open.
 *
 * Opening pushes the current URL with an ids-only record; selection changes
 * replace it. Back off the entry closes through the base close path; the
 * requestClose back() is suppressed so it cannot reopen or double-restore.
 * Forward re-fetches authoritative detail and re-resolves the ids before
 * painting anything. New chat / unauthorized / conversation change bump the
 * generation and strip the payload instead of navigating back.
 */
export function useInspectorHistory(deps: InspectorHistoryDeps) {
  const generationRef = useRef(0);
  const suppressPopstateRef = useRef(false);
  const forwardTokenRef = useRef(0);
  const selectionRef = useRef<InspectorSelection | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const previousConversationIdRef = useRef<string | null>(deps.conversationId);
  const depsRef = useRef(deps);

  depsRef.current = deps;
  selectionRef.current = deps.selection;
  conversationIdRef.current = deps.conversationId;

  const invalidate = useCallback((): void => {
    generationRef.current += 1;
    forwardTokenRef.current += 1;
    suppressPopstateRef.current = false;
    stripInspectorHistoryState(window.history, window.location.href);
  }, []);

  if (deps.invalidateRef) {
    deps.invalidateRef.current = invalidate;
  }

  const requestClose = useCallback((): void => {
    if (selectionRef.current === null) {
      return;
    }
    const isOurs = parseInspectorHistoryState(window.history.state) !== null;
    selectionRef.current = null;
    depsRef.current.onClose();
    if (isOurs) {
      suppressPopstateRef.current = true;
      window.history.back();
    }
  }, []);

  // A conversation change (new chat, unauthorized, loaded id) orphans any
  // inspector entry: bump the generation and strip, never fetch the old ids.
  useEffect(() => {
    if (previousConversationIdRef.current === deps.conversationId) {
      return;
    }
    previousConversationIdRef.current = deps.conversationId;
    invalidate();
  }, [deps.conversationId, invalidate]);

  // Opening pushes once; later selection changes replace our entry.
  useEffect(() => {
    if (deps.selection === null || deps.conversationId === null) {
      return;
    }
    const next = buildInspectorHistoryRecord({
      conversationId: deps.conversationId,
      selection: deps.selection,
      generation: generationRef.current,
    });
    applyInspectorHistoryWrite(window.history, next, window.location.href);
  }, [deps.selection, deps.conversationId]);

  useEffect(() => {
    function handleReopen(record: InspectorHistoryRecord, token: number): void {
      function isStillCurrent(): boolean {
        const current = parseInspectorHistoryState(window.history.state);
        return token === forwardTokenRef.current && current !== null && inspectorRecordsEqual(record, current);
      }

      depsRef.current
        .getConversation(record.conversationId)
        .then((detail) => {
          if (!isStillCurrent()) {
            return;
          }
          const selection = resolveInspectorIdentity(record, detail);
          if (selection === null || !depsRef.current.onAdoptDetail(detail)) {
            stripInspectorHistoryState(window.history, window.location.href);
            return;
          }
          depsRef.current.onOpen(selection);
        })
        .catch((error: unknown) => {
          if (isStillCurrent() && !depsRef.current.handleUnauthorized(error)) {
            stripInspectorHistoryState(window.history, window.location.href);
          }
        });
    }

    function handlePopstate(event: PopStateEvent): void {
      const token = ++forwardTokenRef.current;
      const suppressNextPopstate = suppressPopstateRef.current;
      suppressPopstateRef.current = false;
      const selection = selectionRef.current;
      const conversationId = conversationIdRef.current;
      const currentRecord =
        selection !== null && conversationId !== null
          ? buildInspectorHistoryRecord({
              conversationId,
              selection,
              generation: generationRef.current,
            })
          : null;
      const decision = classifyInspectorPopstate(event.state, {
        generation: generationRef.current,
        conversationId,
        currentRecord,
        suppressNextPopstate,
      });
      if (decision.kind === "ignore") {
        // Restore again after Next handles the asynchronous history traversal.
        if (suppressNextPopstate) {
          depsRef.current.onClose();
        }
      } else if (decision.kind === "close") {
        depsRef.current.onClose();
      } else if (decision.kind === "strip") {
        stripInspectorHistoryState(window.history, window.location.href);
      } else if (decision.kind === "reopen") {
        handleReopen(decision.record, token);
      }
      // "ignore" (our own back()) and "ordinary" (Next navigation) do nothing.
    }

    window.addEventListener("popstate", handlePopstate);
    return () => {
      forwardTokenRef.current += 1;
      window.removeEventListener("popstate", handlePopstate);
    };
  }, []);

  return { requestClose, invalidate };
}
