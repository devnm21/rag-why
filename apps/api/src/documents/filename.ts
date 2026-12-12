import { AppHttpError } from "../http/errors.js";

const ALLOWED_EXTENSIONS = new Set(["pdf", "md", "txt", "csv"]);

const COPY_PARENS_SUFFIX = /(?:\s*\(\d+\))+$/;
const VERSION_SUFFIX =
  /_(?:v\d+(?:_\d+)*|ver_?\d+|version_?\d+|rev_?\d+|final|updated|revised|copy)$/i;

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
  stem = stem.normalize("NFKC").trim();
  const withoutParens = stem.replace(COPY_PARENS_SUFFIX, "").trim();
  if (withoutParens.length > 0) {
    stem = withoutParens;
  }
  stem = stem.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  while (VERSION_SUFFIX.test(stem)) {
    const candidate = stem.replace(VERSION_SUFFIX, "").replace(/^_+|_+$/g, "");
    if (!candidate) {
      break;
    }
    stem = candidate;
  }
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
    .replace(COPY_PARENS_SUFFIX, "")
    .replace(/(?:_|\s|-)(?:v\d+(?:\.\d+)*|ver\s*\d+|version\s*\d+|final|updated|revised)$/i, "")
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
