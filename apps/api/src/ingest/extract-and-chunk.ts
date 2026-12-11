import { assertNever } from "@rag/shared";
import { packPreparedUnits } from "./chunk-pack.js";
import { packPdfUnits } from "./chunk-pack-pdf.js";
import { ExtractionFailedError } from "./errors.js";
import { extractCsvUnits } from "./formats/csv-extract.js";
import { extractMarkdownUnits } from "./formats/markdown-extract.js";
import { extractTextUnits } from "./formats/text-extract.js";
import { extractPdfUnits } from "./pdf/extract-pdf.js";
import {
  DEFAULT_CHUNKING,
  type ChunkingOptions,
  type IngestExtractionResult,
  type IngestFormat,
  type PreparedUnit,
  type VisionExtractor,
} from "./types.js";

export async function extractAndChunk(input: {
  filename: string;
  bytes: Uint8Array;
  format: IngestFormat;
  vision?: VisionExtractor;
  chunking?: { targetTokens?: number; maxTokens?: number };
}): Promise<IngestExtractionResult> {
  const chunking: ChunkingOptions = {
    targetTokens: input.chunking?.targetTokens ?? DEFAULT_CHUNKING.targetTokens,
    maxTokens: input.chunking?.maxTokens ?? DEFAULT_CHUNKING.maxTokens,
  };

  assertValidIngestFormat(input.format);

  const format = input.format;
  let pageCount: number | undefined;

  if (input.bytes.length === 0) {
    return { format, chunks: [] };
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  let prepared: PreparedUnit[] = [];

  switch (format) {
    case "pdf": {
      const pdfResult = await extractPdfUnits(input.bytes, input.vision);
      prepared = pdfResult.units;
      pageCount = pdfResult.pageCount;
      break;
    }
    case "markdown":
      prepared = extractMarkdownUnits(decoder.decode(input.bytes));
      break;
    case "text":
      prepared = extractTextUnits(decoder.decode(input.bytes));
      break;
    case "csv":
      prepared = extractCsvUnits(decoder.decode(input.bytes));
      break;
    default:
      return assertNever(format);
  }

  const chunks =
    format === "pdf"
      ? packPdfUnits(prepared, chunking, input.filename)
      : packPreparedUnits(prepared, chunking, input.filename);
  const result: IngestExtractionResult = { format, chunks };
  if (pageCount !== undefined) {
    result.pageCount = pageCount;
  }
  return result;
}

export function assertValidIngestFormat(format: string): asserts format is IngestFormat {
  if (format !== "pdf" && format !== "markdown" && format !== "text" && format !== "csv") {
    throw new ExtractionFailedError(
      "unsupported_format",
      false,
      null,
      `Unsupported format: ${format}`,
    );
  }
}