import { AppHttpError } from "../http/errors.js";

const ALLOWED_EXTENSIONS = new Set(["pdf", "md", "txt", "csv"]);

export function extensionFromFilename(filename: string): string | null {
  const base = basename(filename);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) {
    return null;
  }
  return base.slice(dot + 1).toLowerCase();
}

export function assertAllowedExtension(filename: string): string {
  const ext = extensionFromFilename(filename);
  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    throw new AppHttpError(422, "UNSUPPORTED_FILE_TYPE", "Unsupported file type");
  }
  return ext;
}

export function normalizeFilenameStem(filename: string): string {
  const base = basename(filename);
  let stem = base;
  const dot = stem.lastIndexOf(".");
  if (dot > 0) {
    const ext = stem.slice(dot + 1).toLowerCase();
    if (ALLOWED_EXTENSIONS.has(ext)) {
      stem = stem.slice(0, dot);
    }
  }
  stem = stem.normalize("NFKC").toLowerCase();
  stem = stem.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  stem = stem.replace(/_v\d+$/i, "").replace(/^_+|_+$/g, "");
  if (!stem) {
    throw new AppHttpError(422, "INVALID_FILENAME", "Filename is not usable after normalization");
  }
  return stem;
}

export function suggestedTitle(filename: string): string {
  const base = basename(filename);
  let stem = base;
  const dot = stem.lastIndexOf(".");
  if (dot > 0) {
    const ext = stem.slice(dot + 1).toLowerCase();
    if (ALLOWED_EXTENSIONS.has(ext)) {
      stem = stem.slice(0, dot);
    }
  }
  stem = stem
    .replace(/(?:_|\s|-)v\d+$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return stem || base;
}

export function clientBasename(filename: string): string {
  return basename(filename);
}

function basename(filename: string): string {
  const normalized = filename.replace(/\\/g, "/");
  const parts = normalized.split("/");
  const last = parts[parts.length - 1] ?? filename;
  try {
    return Buffer.from(last, "utf8").toString("utf8");
  } catch {
    return last;
  }
}