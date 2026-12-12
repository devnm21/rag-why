import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SourceLocation } from "@rag/shared";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { clusterTextLines, linesToPageText } from "../../ingest/pdf/reading-order.js";
import { CorpusSchema, type Corpus } from "./schema.js";

const require = createRequire(fileURLToPath(import.meta.url));
const standardFontDataUrl = `${path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts")}${path.sep}`;

export const DATASET_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../eval/dataset");

/** Native text of one document version, split into the units a SourceLocation addresses. */
export type DocText = {
  format: "pdf" | "markdown" | "text" | "csv";
  /** PDF: one entry per page. Markdown/text: one per line. CSV: one per row (row 1 is the header). */
  units: string[];
};

export type CorpusText = Map<string, DocText>;

export function docVersionKey(doc: string, version: number): string {
  return `${doc}@${version}`;
}

/** Lenient normalization so punctuation variants and whitespace do not cause false mismatches. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function loadCorpusManifest(datasetDir = DATASET_DIR): Corpus {
  const raw = readFileSync(path.join(datasetDir, "corpus.json"), "utf8");
  return CorpusSchema.parse(JSON.parse(raw));
}

async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    standardFontDataUrl,
  }).promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      try {
        const content = await page.getTextContent();
        const items = content.items
          .filter((item) => "str" in item && typeof item.str === "string")
          .map((item) => {
            const t = item as { str: string; transform: number[] };
            return { str: t.str, transform: t.transform };
          });
        pages.push(linesToPageText(clusterTextLines(items)));
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

export async function loadCorpusText(corpus: Corpus, datasetDir = DATASET_DIR): Promise<CorpusText> {
  const out: CorpusText = new Map();
  for (const doc of corpus.documents) {
    for (const version of doc.versions) {
      const file = path.join(datasetDir, "docs", version.file);
      let units: string[];
      try {
        const bytes = readFileSync(file);
        units =
          doc.format === "pdf"
            ? await pdfPages(new Uint8Array(bytes))
            : new TextDecoder("utf-8").decode(bytes).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          continue; // reported as a missing document by the validator
        }
        throw error;
      }
      out.set(docVersionKey(doc.key, version.version), { format: doc.format, units });
    }
  }
  return out;
}

/** Text covered by a location, or null when the location does not fit the document. */
export function textAtLocation(doc: DocText, location: SourceLocation): string | null {
  let start: number;
  let end: number;
  switch (location.kind) {
    case "pdf":
      if (doc.format !== "pdf") return null;
      start = location.pageStart;
      end = location.pageEnd;
      break;
    case "markdown":
      if (doc.format !== "markdown") return null;
      start = location.lineStart;
      end = location.lineEnd;
      break;
    case "text":
      if (doc.format !== "text") return null;
      start = location.lineStart;
      end = location.lineEnd;
      break;
    case "csv":
      if (doc.format !== "csv") return null;
      start = location.rowStart;
      end = location.rowEnd;
      break;
    default:
      return null;
  }
  if (start < 1 || end < start || end > doc.units.length) {
    return null;
  }
  return doc.units.slice(start - 1, end).join("\n");
}

export function allText(doc: DocText): string {
  return doc.units.join("\n");
}
