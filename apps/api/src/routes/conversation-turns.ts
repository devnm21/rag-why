import {
  AdmitTurnInputSchema,
  RetryTurnInputSchema,
} from "@rag/shared";
import { and, eq } from "drizzle-orm";
import type { RequestHandler, Router } from "express";
import type { Response } from "express";
import type { Auth } from "../auth/auth.js";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { messages } from "../db/domain-schema.js";
import { parseJsonBody } from "../http/parse-json-body.js";
import { AppHttpError } from "../http/errors.js";
import { parseRouteIds } from "../http/validate-ids.js";
import {
  admitTurnAttempt,
  cancelTurnAttempt,
  loadTurnRowsAfterExpiry,
  retryTurnAttempt,
} from "../repos/conversations.js";
import { mapTurnFromRows } from "../repos/conversation-presenter.js";
import { assertScopedDocumentsAskable } from "../repos/conversation-scope.js";
import {
  DEFAULT_ATTEMPT_LEASE_SECONDS,
  lockConversationForUpdate,
  notFoundConversation,
} from "../repos/conversation-lock.js";
import { beginChatSse } from "../rag/chat-sse.js";
import { runTurnPipeline } from "../rag/chat-pipeline.js";
import { createChatModelsFromEnv, isChatProviderConfigured, type ChatModels } from "../rag/chat-models.js";
import type { HybridRetriever } from "../rag/retriever.js";
import { abortAttemptSignal } from "../rag/attempt-signals.js";

export type ConversationTurnRoutesDeps = {
  db: Db;
  auth: Auth;
  appEnv: AppEnv;
  models?: ChatModels;
  retriever?: HybridRetriever;
  mutate: RequestHandler[];
};

function providerNotReady(): AppHttpError {
  return new AppHttpError(503, "PROVIDER_NOT_READY", "Chat provider is not configured");
}

function resolveChatModels(deps: ConversationTurnRoutesDeps): ChatModels {
  if (deps.models) {
    return deps.models;
  }
  if (!isChatProviderConfigured(deps.appEnv)) {
    throw providerNotReady();
  }
  return createChatModelsFromEnv(deps.appEnv);
}

function duplicateTurnResponse(res: Response, turn: ReturnType<typeof mapTurnFromRows>): void {
  res.setHeader("Cache-Control", "no-store");
  if (turn.status === "running") {
    res.status(200).json({ outcome: "duplicate", deferred: "detail", turn });
    return;
  }
  res.status(200).json({ outcome: "duplicate", turn });
}

async function loadTurnForAttempt(
  userId: string,
  conversationId: string,
  attemptId: string,
  db: Db,
) {
  const assistantRows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.attemptId, attemptId),
        eq(messages.role, "assistant"),
      ),
    )
    .limit(1);
  const assistant = assistantRows[0];
  if (!assistant?.clientTurnKey) {
    throw notFoundConversation();
  }
  const existing = await loadTurnRowsAfterExpiry(
    userId,
    conversationId,
    assistant.clientTurnKey,
    db,
  );
  if (!existing) {
    throw notFoundConversation();
  }
  return mapTurnFromRows(existing.user, existing.assistant);
}

export function mountConversationTurnRoutes(router: Router, deps: ConversationTurnRoutesDeps): void {
  router.post("/:id/messages", ...deps.mutate, async (req, res, next) => {
    try {
      const { conversationId } = parseRouteIds(req.params, { conversationId: "id" });
      const userId = req.user!.id;
      const body = parseJsonBody(req.body, AdmitTurnInputSchema);

      let existing: Awaited<ReturnType<typeof loadTurnRowsAfterExpiry>> | null = null;
      try {
        existing = await loadTurnRowsAfterExpiry(userId, conversationId!, body.clientTurnKey, deps.db);
      } catch (error) {
        if (error instanceof AppHttpError && error.status === 404) {
          throw notFoundConversation();
        }
        throw error;
      }

      if (existing) {
        if (existing.user.content !== body.question) {
          throw new AppHttpError(409, "CLIENT_TURN_CONFLICT", "Client turn key already used");
        }
        duplicateTurnResponse(res, mapTurnFromRows(existing.user, existing.assistant));
        return;
      }

      const models = resolveChatModels(deps);
      await assertScopedDocumentsAskable(userId, body.scopeDocumentIds, deps.db);

      const admitted = await admitTurnAttempt(
        userId,
        conversationId!,
        body,
        deps.db,
        deps.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      if (admitted.outcome === "duplicate") {
        duplicateTurnResponse(res, admitted.turn);
        return;
      }

      const sse = beginChatSse(res);
      void runTurnPipeline({
        userId,
        conversationId: conversationId!,
        clientTurnKey: body.clientTurnKey,
        attemptId: admitted.turn.attemptId,
        question: body.question,
        scopeDocumentIds: body.scopeDocumentIds,
        leaseSeconds: DEFAULT_ATTEMPT_LEASE_SECONDS,
        models,
        ...(deps.retriever ? { retriever: deps.retriever } : {}),
        db: deps.db,
        sse,
      }).catch((error) => {
        if (!res.headersSent && !res.writableEnded) {
          next(error);
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/messages/retry", ...deps.mutate, async (req, res, next) => {
    try {
      const { conversationId } = parseRouteIds(req.params, { conversationId: "id" });
      const userId = req.user!.id;
      const body = parseJsonBody(req.body, RetryTurnInputSchema);

      await deps.db.transaction(async (tx) => {
        const conversation = await lockConversationForUpdate(userId, conversationId!, tx);
        if (!conversation) {
          throw notFoundConversation();
        }
      });

      const models = resolveChatModels(deps);
      await assertScopedDocumentsAskable(userId, body.scopeDocumentIds, deps.db);

      const rows = await loadTurnRowsAfterExpiry(userId, conversationId!, body.clientTurnKey, deps.db);
      if (!rows) {
        throw notFoundConversation();
      }

      const retried = await retryTurnAttempt(
        userId,
        conversationId!,
        body,
        deps.db,
        deps.appEnv.MAX_CHAT_TURNS_PER_HOUR,
      );
      const sse = beginChatSse(res);
      void runTurnPipeline({
        userId,
        conversationId: conversationId!,
        clientTurnKey: body.clientTurnKey,
        attemptId: retried.turn.attemptId,
        question: rows.user.content,
        scopeDocumentIds: body.scopeDocumentIds,
        leaseSeconds: DEFAULT_ATTEMPT_LEASE_SECONDS,
        models,
        ...(deps.retriever ? { retriever: deps.retriever } : {}),
        db: deps.db,
        sse,
      }).catch((error) => {
        if (!res.headersSent && !res.writableEnded) {
          next(error);
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/attempts/:attemptId/cancel", ...deps.mutate, async (req, res, next) => {
    try {
      const { conversationId, attemptId } = parseRouteIds(req.params, {
        conversationId: "id",
        attemptId: "attemptId",
      });
      const userId = req.user!.id;

      await deps.db.transaction(async (tx) => {
        const conversation = await lockConversationForUpdate(userId, conversationId!, tx);
        if (!conversation) {
          throw notFoundConversation();
        }
      });

      await cancelTurnAttempt(userId, conversationId!, attemptId!, deps.db);
      abortAttemptSignal(attemptId!);

      res.status(200).json({
        turn: await loadTurnForAttempt(userId, conversationId!, attemptId!, deps.db),
      });
    } catch (error) {
      next(error);
    }
  });
}