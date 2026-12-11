import { Router } from "express";
import type { Auth } from "../auth/auth.js";
import { requireAuth } from "../auth/require-auth.js";
import type { Db } from "../db/index.js";
import { AppHttpError } from "../http/errors.js";
import { findDocumentForUser } from "../repos/documents.js";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createTestRoutes(db: Db, auth: Auth): Router {
  const router = Router();

  router.get("/documents/:documentId", requireAuth(auth), async (req, res, next) => {
    try {
      const documentId = req.params.documentId;
      if (!documentId || !uuidPattern.test(documentId)) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      const userId = req.user?.id;
      if (!userId) {
        throw new AppHttpError(401, "UNAUTHORIZED", "Authentication required");
      }
      const document = await findDocumentForUser(db, userId, documentId);
      if (!document) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      res.status(200).json({ document });
    } catch (error) {
      next(error);
    }
  });

  return router;
}