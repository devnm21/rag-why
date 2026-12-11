import type { ExtractionSource, SourceLocation } from "@rag/shared";

export type IngestFormat = "pdf" | "markdown" | "text" | "csv";

export type VisionReason = "table_structure" | "sparse_image";

export type VisionExtractor = (input: {
  pageNumber: number;
  reason: VisionReason;
  png: Uint8Array;
  width: number;
  height: number;
  inheritedHeaderCells: readonly string[] | null;
}) => Promise<{ markdown: string }>;

export type IngestChunk = {
  chunkIndex: number;
  retrievalText: string;
  sourceExcerpt: string;
  extractionSource: ExtractionSource;
  highlightable: boolean;
  location: SourceLocation;
};

export type IngestExtractionResult = {
  format: IngestFormat;
  chunks: IngestChunk[];
  pageCount?: number;
};

export type ChunkingOptions = {
  targetTokens: number;
  maxTokens: number;
};

export const DEFAULT_CHUNKING: ChunkingOptions = {
  targetTokens: 600,
  maxTokens: 800,
};

/** One packable evidence unit before token splitting and chunk merging. */
export type PreparedUnit = {
  sourceExcerpt: string;
  extractionSource: ExtractionSource;
  location: SourceLocation;
  /** Prepended to retrievalText only when this unit opens a chunk. */
  retrievalOnlyPrefix?: string;
  /** Prepended to retrievalText when token-splitting yields a later segment of this unit. */
  continuationRetrievalOnlyPrefix?: string;
  /** Hard-bound row split: no header on fragments and each fragment is its own chunk. */
  omitHeaderOnSplit?: boolean;
  /** When true, this unit is packed alone and never merged with neighbors. */
  standaloneChunk?: boolean;
};