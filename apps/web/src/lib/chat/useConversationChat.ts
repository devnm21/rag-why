import type { ConversationDetail, ConversationSummary } from "@rag/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createConversation,
  getConversation,
  isConversationUnauthorized,
  postMessage,
  postRetry,
  ConversationApiError,
} from "../api/conversations";
import { createTitledConversation } from "./conversationTitle";
import { decideReconcile } from "./reconcile";
import { runAcceptedTurnStream } from "./sendTurn";
import {
  claimEpochRequest,
  createEpochRequestOwnership,
  isEpochCurrent,
  nextEpoch,
  releaseEpochRequest,
  type EpochRequestOwnership,
} from "./sessionEpoch";
import type { ProgressStage } from "./sse";
import {
  isConversationId,
  tombstoneDocumentCitations,
  turnViewFromDetail,
  turnViewsFromDetail,
  type ChatTurnView,
} from "./turnView";

export { isConversationId };

export type SendOutcome = "accepted" | "rejected" | "aborted";
export type RetryOutcome = "accepted" | "failed" | "needs-selection";

type UseConversationChatOptions = {
  onUnauthorized?: () => void;
  onConversationIdChange?: (conversationId: string | null) => void;
  onConversationCreated?: (summary: ConversationSummary) => void;
  onConversationsChanged?: () => void;
};

function errorMessage(error: unknown): string {
  if (error instanceof ConversationApiError) {
    return error.message;
  }
  return "Something went wrong. Please try again.";
}

export function useConversationChat(options?: UseConversationChatOptions) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [turns, setTurns] = useState<readonly ChatTurnView[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [busyTurnKey, setBusyTurnKey] = useState<string | null>(null);

  const conversationIdRef = useRef<string | null>(null);
  const epochRef = useRef(0);
  const turnsRef = useRef<readonly ChatTurnView[]>([]);
  const requestOwnershipRef = useRef<EpochRequestOwnership>(createEpochRequestOwnership());
  /** Explicit ready scope sent this session, keyed by clientTurnKey. Never persisted. */
  const scopeByTurnKeyRef = useRef(new Map<string, readonly string[]>());
  const deletedDocumentIdsRef = useRef(new Set<string>());
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  const isCurrent = useCallback(
    (capturedEpoch: number) => isEpochCurrent(capturedEpoch, epochRef.current),
    [],
  );
  const bumpEpoch = useCallback(() => {
    epochRef.current = nextEpoch(epochRef.current);
  }, []);

  const handleUnauthorized = useCallback(
    (error: unknown): boolean => {
      if (!isConversationUnauthorized(error)) {
        return false;
      }
      bumpEpoch();
      conversationIdRef.current = null;
      turnsRef.current = [];
      scopeByTurnKeyRef.current.clear();
      deletedDocumentIdsRef.current.clear();
      setConversationId(null);
      setTurns([]);
      setSendError(null);
      setThreadError(null);
      setBusyTurnKey(null);
      setLoadingConversation(false);
      callbacksRef.current?.onUnauthorized?.();
      return true;
    },
    [bumpEpoch],
  );

  const applyDetail = useCallback((detail: ConversationDetail) => {
    let views = turnViewsFromDetail(detail);
    for (const documentId of deletedDocumentIdsRef.current) {
      views = tombstoneDocumentCitations(views, documentId);
    }
    turnsRef.current = views;
    setTurns(views);
    return views;
  }, []);

  const loadConversation = useCallback(
    async (id: string): Promise<boolean> => {
      if (!isConversationId(id)) {
        return false;
      }
      bumpEpoch();
      const epoch = epochRef.current;
      if (conversationIdRef.current !== id) {
        conversationIdRef.current = null;
        turnsRef.current = [];
        setConversationId(null);
        setTurns([]);
      }
      setBusyTurnKey(null);
      setSendError(null);
      setLoadingConversation(true);
      setThreadError(null);
      try {
        const detail = await getConversation(id);
        if (!isCurrent(epoch)) return false;
        conversationIdRef.current = detail.id;
        setConversationId(detail.id);
        applyDetail(detail);
        return true;
      } catch (error) {
        if (!isCurrent(epoch)) return false;
        if (handleUnauthorized(error)) {
          return false;
        }
        setThreadError(errorMessage(error));
        return false;
      } finally {
        if (isCurrent(epoch)) setLoadingConversation(false);
      }
    },
    [applyDetail, bumpEpoch, handleUnauthorized, isCurrent],
  );

  const refetchDetail = useCallback(async (): Promise<ConversationDetail | null> => {
    const id = conversationIdRef.current;
    if (id === null) {
      return null;
    }
    return getConversation(id);
  }, []);

  const reconcileIntoView = useCallback(
    async (clientTurnKey: string, interruptedHint: boolean) => {
      const epoch = epochRef.current;
      let detail: ConversationDetail | null;
      try {
        detail = await refetchDetail();
      } catch (error) {
        if (!isCurrent(epoch)) return;
        if (handleUnauthorized(error)) {
          return;
        }
        setTurns((previous) =>
          previous.map((turn) =>
            turn.clientTurnKey === clientTurnKey
              ? { ...turn, phase: "couldnt-check" as const, stage: null }
              : turn,
          ),
        );
        return;
      }
      if (!isCurrent(epoch)) return;
      if (detail === null) {
        return;
      }
      const decision = decideReconcile(detail, clientTurnKey, { interruptedHint });
      const views = applyDetail(detail);
      if (decision.kind === "couldnt-check") {
        // Keep the locally known question; show Check again, never a fake answer.
        setTurns((previous) => {
          const known = previous.find((turn) => turn.clientTurnKey === clientTurnKey);
          if (!known) {
            return previous;
          }
          const merged: ChatTurnView = {
            ...known,
            phase: "couldnt-check",
            answer: null,
          };
          return previous.map((turn) =>
            turn.clientTurnKey === clientTurnKey ? merged : views.find((v) => v.clientTurnKey === turn.clientTurnKey) ?? turn,
          );
        });
      }
    },
    [applyDetail, handleUnauthorized, isCurrent, refetchDetail],
  );

  const patchTurn = useCallback((clientTurnKey: string, patch: Partial<ChatTurnView>) => {
    setTurns((previous) =>
      previous.map((turn) =>
        turn.clientTurnKey === clientTurnKey ? { ...turn, ...patch } : turn,
      ),
    );
  }, []);

  async function runStreamForTurn(
    clientTurnKey: string,
    response: Response,
    epoch: number,
  ): Promise<RetryOutcome> {
    const id = conversationIdRef.current;
    if (id === null) {
      return "failed";
    }
    const acceptedTurn = turnsRef.current.find(
      (turn) => turn.clientTurnKey === clientTurnKey,
    );
    setBusyTurnKey(clientTurnKey);
    try {
      const decision = await runAcceptedTurnStream(
        response,
        { conversationId: id, clientTurnKey },
        async () => {
          const detail = await refetchDetail();
          if (detail === null) {
            throw new Error("No active conversation");
          }
          return detail;
        },
        {
          onAccepted: (attemptId) => {
            if (!isCurrent(epoch)) return;
            patchTurn(clientTurnKey, {
              phase: "in-progress",
              stage: "retrieving",
              attemptId,
            });
          },
          onStage: (stage: ProgressStage) => {
            if (!isCurrent(epoch)) return;
            patchTurn(clientTurnKey, { phase: "in-progress", stage });
          },
        },
      );
      if (!isCurrent(epoch)) return "failed";
      if (decision.kind === "saved") {
        const detail = await refetchDetail().catch(() => null);
        if (!isCurrent(epoch)) return "failed";
        if (detail !== null) {
          applyDetail(detail);
        } else {
          patchTurn(clientTurnKey, {
            phase: "saved",
            stage: null,
            answer: decision.turn.answer ?? null,
          });
        }
        void acceptedTurn;
        callbacksRef.current?.onConversationsChanged?.();
        return "accepted";
      }
      if (decision.kind === "interrupted") {
        patchTurn(clientTurnKey, { phase: "interrupted", stage: null, answer: null });
        return "accepted";
      }
      if (decision.kind === "running") {
        patchTurn(clientTurnKey, { phase: "running", stage: null, answer: null });
        return "accepted";
      }
      patchTurn(clientTurnKey, { phase: "couldnt-check", stage: null, answer: null });
      return "accepted";
    } finally {
      if (isCurrent(epoch)) setBusyTurnKey(null);
    }
  }

  const sendMessage = useCallback(
    async (input: {
      question: string;
      scopeDocumentIds: readonly string[];
    }): Promise<SendOutcome> => {
      const question = input.question.trim();
      if (question === "" || input.scopeDocumentIds.length === 0) {
        return "aborted";
      }
      const epoch = epochRef.current;
      if (!claimEpochRequest(requestOwnershipRef.current, epoch)) {
        return "aborted";
      }
      let createdConversation = false;
      try {
        setSendError(null);
        const clientTurnKey = crypto.randomUUID();
        const scope = [...input.scopeDocumentIds];
        if (conversationIdRef.current === null) {
          const created = await createTitledConversation(question, createConversation);
          if (!isCurrent(epoch)) return "aborted";
          conversationIdRef.current = created.conversation.id;
          setConversationId(created.conversation.id);
          createdConversation = true;
          callbacksRef.current?.onConversationCreated?.(created.conversation);
          callbacksRef.current?.onConversationsChanged?.();
          callbacksRef.current?.onConversationIdChange?.(created.conversation.id);
        }
        const conversationIdNow = conversationIdRef.current;
        if (conversationIdNow === null) {
          return "aborted";
        }
        const optimistic: ChatTurnView = {
          clientTurnKey,
          question,
          phase: "sending",
          stage: null,
          attemptId: null,
          answer: null,
        };
        turnsRef.current = [...turnsRef.current, optimistic];
        setTurns(turnsRef.current);
        let response: Response;
        try {
          response = await postMessage(conversationIdNow, {
            clientTurnKey,
            question,
            scopeDocumentIds: scope,
          });
        } catch (error) {
          if (!isCurrent(epoch)) return "aborted";
          // Pre-stream failure (e.g. route absent): remove the optimistic
          // turn, keep the composer draft and scope exactly as they were.
          turnsRef.current = turnsRef.current.filter(
            (turn) => turn.clientTurnKey !== clientTurnKey,
          );
          setTurns(turnsRef.current);
          if (handleUnauthorized(error)) {
            return "aborted";
          }
          setSendError(
            `The question could not be sent. ${errorMessage(error)} Your draft and document selection are unchanged.`,
          );
          return "rejected";
        }
        if (!isCurrent(epoch)) return "aborted";
        scopeByTurnKeyRef.current.set(clientTurnKey, scope);
        await runStreamForTurn(clientTurnKey, response, epoch);
        return "accepted";
      } catch (error) {
        if (!isCurrent(epoch)) return "aborted";
        if (handleUnauthorized(error)) {
          return "aborted";
        }
        if (!createdConversation) {
          setSendError(
            `The question could not be sent. ${errorMessage(error)} Your draft and document selection are unchanged.`,
          );
        } else {
          setSendError(errorMessage(error));
        }
        return "rejected";
      } finally {
        releaseEpochRequest(requestOwnershipRef.current, epoch);
      }
    },
    [handleUnauthorized, isCurrent, patchTurn],
  );

  const retryTurn = useCallback(
    async (input: {
      clientTurnKey: string;
      scopeDocumentIds: readonly string[];
    }): Promise<RetryOutcome> => {
      const epoch = epochRef.current;
      if (!claimEpochRequest(requestOwnershipRef.current, epoch)) {
        return "failed";
      }
      try {
        const id = conversationIdRef.current;
        if (id === null || input.scopeDocumentIds.length === 0) {
          return "needs-selection";
        }
        setSendError(null);
        const scope = [...input.scopeDocumentIds];
        // Replacement occupies the same assistant slot; no new user bubble.
        patchTurn(input.clientTurnKey, {
          phase: "sending",
          stage: null,
          answer: null,
        });
        let response: Response;
        try {
          response = await postRetry(id, {
            clientTurnKey: input.clientTurnKey,
            scopeDocumentIds: scope,
          });
        } catch (error) {
          if (!isCurrent(epoch)) return "failed";
          patchTurn(input.clientTurnKey, { phase: "interrupted", stage: null });
          if (!handleUnauthorized(error)) {
            setSendError(errorMessage(error));
          }
          return "failed";
        }
        if (!isCurrent(epoch)) return "failed";
        scopeByTurnKeyRef.current.set(input.clientTurnKey, scope);
        return await runStreamForTurn(input.clientTurnKey, response, epoch);
      } finally {
        releaseEpochRequest(requestOwnershipRef.current, epoch);
      }
    },
    [handleUnauthorized, isCurrent, patchTurn],
  );

  const checkAgain = useCallback(
    async (clientTurnKey: string): Promise<void> => {
      patchTurn(clientTurnKey, { phase: "in-progress", stage: "checking" });
      await reconcileIntoView(clientTurnKey, false);
    },
    [patchTurn, reconcileIntoView],
  );

  const tombstoneDocument = useCallback((documentId: string) => {
    deletedDocumentIdsRef.current.add(documentId);
    setTurns((previous) => tombstoneDocumentCitations(previous, documentId));
    turnsRef.current = tombstoneDocumentCitations(turnsRef.current, documentId);
  }, []);

  /** Refetch authoritative detail (after delete / exact-source missing) and re-apply tombstones. */
  const reconcileConversation = useCallback(async (): Promise<void> => {
    const epoch = epochRef.current;
    try {
      const detail = await refetchDetail();
      if (!isCurrent(epoch)) return;
      if (detail !== null) {
        applyDetail(detail);
      }
    } catch (error) {
      if (!isCurrent(epoch)) return;
      if (!handleUnauthorized(error)) {
        setThreadError(errorMessage(error));
      }
    }
  }, [applyDetail, handleUnauthorized, isCurrent, refetchDetail]);

  const storedScopeFor = useCallback((clientTurnKey: string): readonly string[] | null => {
    return scopeByTurnKeyRef.current.get(clientTurnKey) ?? null;
  }, []);

  /** Apply fresh detail only to the open conversation. The caller guards its request. */
  const adoptDetail = useCallback(
    (detail: ConversationDetail): boolean => {
      if (conversationIdRef.current !== detail.id) {
        return false;
      }
      applyDetail(detail);
      return true;
    },
    [applyDetail],
  );

  const resetChat = useCallback(() => {
    bumpEpoch();
    conversationIdRef.current = null;
    turnsRef.current = [];
    scopeByTurnKeyRef.current.clear();
    deletedDocumentIdsRef.current.clear();
    setConversationId(null);
    setTurns([]);
    setSendError(null);
    setThreadError(null);
    setBusyTurnKey(null);
    setLoadingConversation(false);
  }, [bumpEpoch]);

  return {
    conversationId,
    turns,
    sendError,
    threadError,
    loadingConversation,
    busyTurnKey,
    loadConversation,
    adoptDetail,
    handleUnauthorized,
    sendMessage,
    retryTurn,
    checkAgain,
    tombstoneDocument,
    reconcileConversation,
    storedScopeFor,
    resetChat,
    clearSendError: () => setSendError(null),
  };
}

export { turnViewFromDetail };
