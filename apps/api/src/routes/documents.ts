import type { Auth } from "../auth/auth.js";
import { requireAuth } from "../auth/require-auth.js";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { publishIngestForVersion } from "../documents/dispatch.js";
import { contentDisposition, kindFromExtension, mimeTypeForKind } from "../documents/file-kind.js";
import { loadDocumentSummaries, loadDocumentSummary } from "../documents/load-summary.js";
import { planByteRange } from "../documents/range.js";
import { cleanupTempUpload, streamMultipartFile } from "../documents/upload-stream.js";
import { commitUploadedFile } from "../documents/upload-flow.js";
import { validateUploadedFile } from "../documents/validate-upload.js";
import { normalizeFilenameStem, suggestedTitle } from "../documents/filename.js";
import { AppHttpError } from "../http/errors.js";
import { paramId } from "../http/params.js";
import { requireTrustedOrigin } from "../http/trusted-origin.js";
import {
  countDocumentsForUser,
  deleteDocumentWithCleanup,
  findDocumentForUser,
  findVersionForUser,
  listDocumentsByStem,
  listVersionsForDocuments,
  retryFailedVersion,
} from "../repos/documents.js";
import type { StorageServices } from "../storage/services.js";
import { Router, type Request, type Response, type NextFunction } from "express";
import { extensionFromFilename } from "../documents/filename.js";
import { mapDocumentSummary } from "../documents/summary.js";

export type DocumentRoutesDeps = {
  db: Db;
  auth: Auth;
  appEnv: AppEnv;
  storage: StorageServices;
  publishIngest?: typeof publishIngestForVersion;
};

export function createDocumentRoutes(deps: DocumentRoutesDeps): Router {
  const router = Router();
  const publish = deps.publishIngest ?? publishIngestForVersion;

  router.use(requireAuth(deps.auth));

  router.get("/", async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const documents = await loadDocumentSummaries(userId, deps.db);
      res.status(200).json({ documents });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const summary = await loadDocumentSummary(userId, paramId(req.params, "id"), deps.db);
      if (!summary) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      res.status(200).json({ document: summary });
    } catch (error) {
      next(error);
    }
  });

  const mutate = [requireTrustedOrigin(deps.appEnv)];

  router.post("/check-upload", ...mutate, (req, res, next) => {
    void handleCheckUpload(req, res, next, deps);
  });

  router.post("/", ...mutate, (req, res, next) => {
    void handleNewUpload(req, res, next, deps, publish);
  });

  router.post("/:id/versions", ...mutate, (req, res, next) => {
    void handleReplacementUpload(req, res, next, deps, publish);
  });

  router.post("/:id/versions/:verId/retry", ...mutate, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const documentId = paramId(req.params, "id");
      const versionId = paramId(req.params, "verId");
      const doc = await findDocumentForUser(userId, documentId, deps.db);
      if (!doc) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      const target = await findVersionForUser(userId, documentId, versionId, deps.db);
      if (!target) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      const updated = await deps.db.transaction(async (tx) =>
        retryFailedVersion(userId, documentId, versionId, tx),
      );
      void publish(deps.db, deps.storage, {
        id: updated.id,
        documentId: updated.documentId,
        userId: updated.userId,
        ingestGeneration: updated.ingestGeneration,
        ingestDispatchAttempts: updated.ingestDispatchAttempts,
      });
      const summary = await loadDocumentSummary(userId, documentId, deps.db);
      if (!summary) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      res.status(202).json({ document: summary });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:id", ...mutate, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const documentId = paramId(req.params, "id");
      const doc = await findDocumentForUser(userId, documentId, deps.db);
      if (!doc) {
        throw new AppHttpError(404, "NOT_FOUND", "Document not found");
      }
      const { jobIds } = await deps.db.transaction((tx) =>
        deleteDocumentWithCleanup(userId, documentId, doc.title, tx),
      );
      for (const jobId of jobIds) {
        try {
          await deps.storage.blobDeleteQueue.publish({ jobId });
        } catch (error) {
          console.error("[delete] blob-delete publish failed", error);
        }
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  const fileHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await serveVersionFile(req, res, deps);
    } catch (error) {
      next(error);
    }
  };
  router.get("/:id/versions/:verId/file", fileHandler);
  router.head("/:id/versions/:verId/file", fileHandler);

  return router;
}

async function handleCheckUpload(
  req: Request,
  res: Response,
  next: NextFunction,
  deps: DocumentRoutesDeps,
): Promise<void> {
  let tempPath: string | undefined;
  try {
    const streamed = await streamMultipartFile(req, deps.appEnv);
    tempPath = streamed.tempPath;
    const validated = await validateUploadedFile(streamed.tempPath, streamed.filename, deps.appEnv);
    const stem = normalizeFilenameStem(streamed.filename);
    const owned = await listDocumentsByStem(req.user!.id, stem, deps.db);
    const versions = await listVersionsForDocuments(
      req.user!.id,
      owned.map((d) => d.id),
      deps.db,
    );
    const byDoc = new Map<string, typeof versions>();
    for (const v of versions) {
      const list = byDoc.get(v.documentId) ?? [];
      list.push(v);
      byDoc.set(v.documentId, list);
    }
    const matches = owned.map((doc) =>
      mapDocumentSummary(doc, byDoc.get(doc.id) ?? [], doc.activeVersionId),
    );
    res.status(200).json({
      filename: streamed.filename,
      suggestedTitle: suggestedTitle(streamed.filename),
      normalizedStem: stem,
      file: {
        kind: validated.kind,
        mimeType: validated.mimeType,
        sizeBytes: streamed.sizeBytes,
        pageCount: validated.pageCount,
      },
      matches,
    });
  } catch (error) {
    next(error);
  } finally {
    await cleanupTempUpload(tempPath);
  }
}

async function handleNewUpload(
  req: Request,
  res: Response,
  next: NextFunction,
  deps: DocumentRoutesDeps,
  publish: DocumentRoutesDeps["publishIngest"],
): Promise<void> {
  let tempPath: string | undefined;
  try {
    const existingCount = await countDocumentsForUser(req.user!.id, deps.db);
    if (existingCount >= deps.appEnv.MAX_DOCS_PER_USER) {
      throw new AppHttpError(409, "DOCUMENT_QUOTA_EXCEEDED", "Document quota exceeded");
    }
    const streamed = await streamMultipartFile(req, deps.appEnv);
    tempPath = streamed.tempPath;
    const validated = await validateUploadedFile(streamed.tempPath, streamed.filename, deps.appEnv);
    const result = await commitUploadedFile(
      deps.db,
      deps.storage,
      deps.appEnv,
      req.user!.id,
      streamed.tempPath,
      streamed.filename,
      validated,
      streamed.sha256,
      streamed.sizeBytes,
      { kind: "new" },
    );
    res.status(202).json({ document: result.summary });
  } catch (error) {
    next(error);
  } finally {
    await cleanupTempUpload(tempPath);
  }
}

async function handleReplacementUpload(
  req: Request,
  res: Response,
  next: NextFunction,
  deps: DocumentRoutesDeps,
  _publish: DocumentRoutesDeps["publishIngest"],
): Promise<void> {
  let tempPath: string | undefined;
  try {
    const documentId = paramId(req.params, "id");
    const streamed = await streamMultipartFile(req, deps.appEnv);
    tempPath = streamed.tempPath;
    const validated = await validateUploadedFile(streamed.tempPath, streamed.filename, deps.appEnv);
    const result = await commitUploadedFile(
      deps.db,
      deps.storage,
      deps.appEnv,
      req.user!.id,
      streamed.tempPath,
      streamed.filename,
      validated,
      streamed.sha256,
      streamed.sizeBytes,
      { kind: "replacement", documentId },
    );
    res.status(202).json({ document: result.summary });
  } catch (error) {
    next(error);
  } finally {
    await cleanupTempUpload(tempPath);
  }
}

async function serveVersionFile(req: Request, res: Response, deps: DocumentRoutesDeps): Promise<void> {
  const userId = req.user!.id;
  const documentId = paramId(req.params, "id");
  const versionId = paramId(req.params, "verId");
  const version = await findVersionForUser(userId, documentId, versionId, deps.db);
  if (!version || !version.blobPath || version.sizeBytes == null) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }
  const ext = extensionFromFilename(version.blobPath) ?? "bin";
  const kind = kindFromExtension(ext);
  const mime = mimeTypeForKind(kind);
  const filename = version.blobPath.split("/").pop() ?? "file";
  const size = version.sizeBytes;
  const plan = planByteRange(req.headers.range, size);

  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", contentDisposition(kind, filename));

  if (plan.kind === "unsatisfiable") {
    res.status(416);
    res.setHeader("Content-Range", `bytes */${size}`);
    res.json({
      error: { code: "RANGE_NOT_SATISFIABLE", message: "Range not satisfiable" },
    });
    return;
  }

  if (plan.kind === "partial") {
    const count = plan.end - plan.start + 1;
    res.status(206);
    res.setHeader("Content-Range", `bytes ${plan.start}-${plan.end}/${size}`);
    res.setHeader("Content-Length", String(count));
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = await deps.storage.blobs.openRange(version.blobPath, plan.start, count);
    stream.on("error", () => res.destroy());
    req.on("close", () => stream.destroy());
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader("Content-Length", String(size));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = await deps.storage.blobs.openRange(version.blobPath, 0, size);
  stream.on("error", () => res.destroy());
  req.on("close", () => stream.destroy());
  stream.pipe(res);
}