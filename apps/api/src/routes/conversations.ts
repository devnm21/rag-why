import {
  CreateConversationBodySchema,
  PatchConversationBodySchema,
} from "@rag/shared";
import { Router } from "express";
import type { Auth } from "../auth/auth.js";
import { requireAuth } from "../auth/require-auth.js";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { parseJsonBody } from "../http/parse-json-body.js";
import { requireTrustedOrigin } from "../http/trusted-origin.js";
import { parseRouteIds } from "../http/validate-ids.js";
import {
  createConversationForUser,
  deleteConversationForUser,
  listConversationsForUser,
  loadConversationDetailForUser,
  normalizeCreateConversationTitle,
  updateConversationTitleForUser,
} from "../repos/conversations.js";
import type { ChatModels } from "../rag/chat-models.js";
import type { HybridRetriever } from "../rag/retriever.js";
import { mountConversationTurnRoutes } from "./conversation-turns.js";

export type ConversationRoutesDeps = {
  db: Db;
  auth: Auth;
  appEnv: AppEnv;
  models?: ChatModels;
  retriever?: HybridRetriever;
};

export function createConversationRoutes(deps: ConversationRoutesDeps): Router {
  const router = Router();
  const mutate = [requireTrustedOrigin(deps.appEnv)];

  router.use(requireAuth(deps.auth));

  router.get("/", async (req, res, next) => {
    try {
      const result = await listConversationsForUser(req.user!.id, deps.db);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post("/", ...mutate, async (req, res, next) => {
    try {
      const body = parseJsonBody(req.body, CreateConversationBodySchema);
      const title = normalizeCreateConversationTitle(body.title);
      const conversation = await createConversationForUser(req.user!.id, title, deps.db);
      res.status(201).json({ conversation });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const { conversationId } = parseRouteIds(req.params, { conversationId: "id" });
      const conversation = await loadConversationDetailForUser(
        req.user!.id,
        conversationId!,
        deps.db,
      );
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({ conversation });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id", ...mutate, async (req, res, next) => {
    try {
      const { conversationId } = parseRouteIds(req.params, { conversationId: "id" });
      const body = parseJsonBody(req.body, PatchConversationBodySchema);
      const conversation = await updateConversationTitleForUser(
        req.user!.id,
        conversationId!,
        body.title,
        deps.db,
      );
      res.status(200).json({ conversation });
    } catch (error) {
      next(error);
    }
  });

  mountConversationTurnRoutes(router, { ...deps, mutate });

  router.delete("/:id", ...mutate, async (req, res, next) => {
    try {
      const { conversationId } = parseRouteIds(req.params, { conversationId: "id" });
      await deleteConversationForUser(req.user!.id, conversationId!, deps.db);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}