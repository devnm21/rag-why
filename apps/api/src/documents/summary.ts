import { z } from "zod";
import type {
  DocumentBrief,
  DocumentSummary,
  DocumentVersionSummary,
} from "@rag/shared";
import type { documentVersions, documents } from "../db/domain-schema.js";

type DocumentRow = typeof documents.$inferSelect;
type VersionRow = typeof documentVersions.$inferSelect;

const starterQuestionsSchema = z.array(z.string());

export function displayOriginalFilenameFromRow(version: VersionRow): string {
  if (version.originalFilename && version.originalFilename.length > 0) {
    return version.originalFilename;
  }
  const fromPath = version.blobPath?.split("/").pop();
  if (fromPath && fromPath.length > 0) {
    return fromPath;
  }
  return `${version.id}.bin`;
}

export function mapVersionRow(version: VersionRow): DocumentVersionSummary {
  const failure =
    version.failureMessage != null
      ? {
          message: version.failureMessage,
          retryable: version.retryable === true,
        }
      : null;

  return {
    id: version.id,
    versionNumber: version.versionNumber,
    status: version.status,
    ingestStage: version.ingestStage,
    sizeBytes: version.sizeBytes ?? 0,
    mimeType: version.mimeType ?? "application/octet-stream",
    originalFilename: displayOriginalFilenameFromRow(version),
    pageCount: version.pageCount,
    failure,
    createdAt: version.createdAt.toISOString(),
    completedAt: version.completedAt ? version.completedAt.toISOString() : null,
  };
}

function briefFromActiveVersion(active: VersionRow | null): DocumentBrief | null {
  if (!active || active.status !== "ready") {
    return null;
  }
  if (!active.summary || !active.docType || !active.starterQuestions) {
    return null;
  }
  const questions = starterQuestionsSchema.safeParse(active.starterQuestions);
  if (!questions.success || questions.data.length === 0) {
    return null;
  }
  return {
    summary: active.summary,
    docType: active.docType,
    statedEffectiveDate: active.statedEffectiveDate,
    starterQuestions: questions.data,
  };
}

export function mapDocumentSummary(
  document: DocumentRow,
  versions: VersionRow[],
  activeVersionId: string | null,
): DocumentSummary {
  const sorted = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  const latest = sorted[0] ?? null;
  const active = activeVersionId
    ? (versions.find((v) => v.id === activeVersionId) ?? null)
    : null;

  return {
    id: document.id,
    title: document.title,
    filenameStem: document.filenameStem,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    activeVersion: active ? mapVersionRow(active) : null,
    latestVersion: latest ? mapVersionRow(latest) : null,
    brief: briefFromActiveVersion(active),
  };
}