import type { ExtractionSource, SourceLocation } from "@rag/shared";

export type HybridScopePin = {
  documentId: string;
  versionId: string;
};

export type HybridRetrieveInput = {
  userId: string;
  queryText: string;
  queryEmbedding: number[];
  scope: readonly HybridScopePin[];
  signal: AbortSignal;
};

export type RetrievedCandidate = {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  filename: string;
  title: string;
  location: SourceLocation;
  extractionSource: ExtractionSource;
  sourceExcerpt: string;
  retrievalText: string;
  denseRank: number | null;
  lexicalRank: number | null;
};

export type HybridRetriever = {
  retrieve(input: HybridRetrieveInput): Promise<RetrievedCandidate[]>;
};