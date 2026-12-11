import type { Auth } from "../auth/auth.js";
import { requireAuth } from "../auth/require-auth.js";
import type { AppEnv } from "../config/env.js";
import type { Db } from "../db/index.js";
import { publishIngestForVersion, type PublishIngestFn } from "../documents/publish-ingest.js";
import { contentDisposition, kindFromExtension, mimeTypeForKind } from "../documents/file-kind.js";
import { loadDocumentSummaries, loadDocumentSummary } from "../documents/load-summary.js";
import { planByteRange } from "../documents/range.js";
import { cleanupTempUpload, streamMultipartFile } from "../documents/upload-stream.js";
import { commitUploadedFile } from "../documents/upload-flow.js";
import { validateUploadedFile } from "../documents/validate-upload.js";
import { normalizeFilenameStem, suggestedTitle } from "../documents/filename.js";
import { displayOriginalFilenameFromRow, mapDocumentSummary } from "../documents/summary.js";
import { AppHttpError } from "../http/errors.js";
import { parseRouteIds } from "../http/validate-ids.js";
import { requireTrustedOrigin } from "../http/trusted-origin.js";
import {
  countDocumentsForUser,
  deleteDocumentWithCleanup,
  findVersionForUser,
  listDocumentsByStem,
  listVersionsForDocuments,
  retryFailedVersion,
} from "../repos/documents.js";
import type { StorageServices } from "../storage/services.js";
import { Router, type Request, type Response, type NextFunction } from "express";

export type DocumentRoutesDeps = {
  db: Db;
  auth: Auth;
  appEnv: AppEnv;
  storage: StorageServices;
  publishIngest?: PublishIngestFn;
};

export function createDocumentRoutes(deps: DocumentRoutesDeps): Router {
  const router = Router();
  const publishIngest = deps.publishIngest ?? publishIngestForVersion;

  router.use(requireAuth(deps.auth));

  router.get("/", async (req, res, next) => {
    try {
      const documents = await loadDocumentSummaries(req.user!.id, deps.db);
      res.status(200).json({ documents });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const { documentId } = parseRouteIds(req.params, { documentId: "id" });
      const summary = await loadDocumentSummary(req.user!.id, documentId!, deps.db);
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
    void handleNewUpload(req, res, next, deps, publishIngest);
  });

  router.post("/:id/versions", ...mutate, (req, res, next) => {
    void handleReplacementUpload(req, res, next, deps, publishIngest);
  });

  router.post("/:id/versions/:verId/retry", ...mutate, async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const { documentId, versionId } = parseRouteIds(req.params, { documentId: "id", versionId: "verId" });
      const retryResult = await deps.db.transaction(async (tx) =>
        retryFailedVersion(userId, documentId!, versionId!, tx),
      );
      if (retryResult.shouldPublish) {
        await publishIngest(deps.db, deps.storage, {
          id: retryResult.version.id,
          documentId: retryResult.version.documentId,
          userId: retryResult.version.userId,
          ingestGeneration: retryResult.version.ingestGeneration,
          ingestDispatchAttempts: retryResult.version.ingestDispatchAttempts,
        });
      }
      const summary = await loadDocumentSummary(userId, documentId!, deps.db);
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
      const { documentId } = parseRouteIds(req.params, { documentId: "id" });
      const { jobIds } = await deps.db.transaction(async (tx) =>
        deleteDocumentWithCleanup(userId, documentId!, tx),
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
  publishIngest: PublishIngestFn,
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
      publishIngest,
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
  publishIngest: PublishIngestFn,
): Promise<void> {
  let tempPath: string | undefined;
  try {
    const { documentId } = parseRouteIds(req.params, { documentId: "id" });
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
      { kind: "replacement", documentId: documentId! },
      publishIngest,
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
  const { documentId, versionId } = parseRouteIds(req.params, { documentId: "id", versionId: "verId" });
  const version = await findVersionForUser(userId, documentId!, versionId!, deps.db);
  if (!version || !version.blobPath || version.sizeBytes == null) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }
  const ext = version.blobPath.split(".").pop() ?? "bin";
  const kind = kindFromExtension(ext);
  const mime = mimeTypeForKind(kind);
  const filename = displayOriginalFilenameFromRow(version);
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
    stream.on("error", () => {
      if (!res.writableEnded) {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!res.writableEnded) {
        stream.destroy();
      }
    });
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
  stream.on("error", () => {
    if (!res.writableEnded) {
      res.destroy();
    }
  });
  res.on("close", () => {
    if (!res.writableEnded) {
      stream.destroy();
    }
  });
  stream.pipe(res);
}