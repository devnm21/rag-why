import { ExtractionSourceSchema, SourceLocationSchema } from "@rag/shared";
import { and, DrizzleQueryError, eq, inArray, sql, type SQL } from "drizzle-orm";
import pg from "pg";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { documents, documentVersions } from "../db/domain-schema.js";
import { EMBEDDING_DIMENSIONS, embeddingVectorLiteral } from "../ingest/embeddings.js";
import { AppHttpError } from "../http/errors.js";
import { requireUuidParam } from "../http/validate-ids.js";
import {
  authenticCsvHeader,
  authenticPipeHeader,
} from "../rag/table-evidence.js";
import type { EvidenceHeaderSource } from "../rag/table-evidence.js";
import { FINAL_CANDIDATE_LIMIT, rankRetrievalCandidates } from "../rag/rank.js";
import { EXACT_DENSE_FALLBACK_THRESHOLD } from "./retrieval-constants.js";
import { shouldUseExactDenseFallback } from "./retrieval-fallback.js";
import {
  denseAnnSelect,
  denseExactSelect,
  hnswEligibilityProbeSelect,
  scopeFilterSql,
  uuidArray,
} from "./retrieval-sql.js";

export type RetrievalQuery = {
  text: string;
  embedding: readonly number[];
};

export type ScopedRetrievalHit = {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  originalFilename: string;
  sourceExcerpt: string;
  retrievalText: string;
  location: z.infer<typeof SourceLocationSchema>;
  extractionSource: "verbatim" | "vision_extracted";
  marker: number;
};

export type RetrieveScopedChunksScopeDocument = {
  documentId: string;
  versionId: string;
  versionNumber: number;
};

export type RetrieveScopedChunksLegRankings = {
  denseIds: readonly string[];
  lexicalIds: readonly string[];
  scope: {
    documents: readonly RetrieveScopedChunksScopeDocument[];
    citableEmbeddedCount: number;
  };
};

export type RetrieveScopedChunksResult = {
  hits: ScopedRetrievalHit[];
  headerSources: EvidenceHeaderSource[];
  legRankings?: RetrieveScopedChunksLegRankings;
};

export type RetrieveScopedChunksOptions = {
  onScopeResolved?: () => Promise<void>;
  /** Fused hit cap (1–50). Default 8. Values above 8 yield marker 0 on hits (not citation markers). */
  candidateLimit?: number;
  includeLegRankings?: boolean;
};

/** @deprecated Use {@link RetrieveScopedChunksOptions}. */
export type RetrieveScopedChunksHooks = Pick<RetrieveScopedChunksOptions, "onScopeResolved">;

type ScopePair = {
  documentId: string;
  versionId: string;
  title: string;
  versionNumber: number;
  originalFilename: string;
};

type ChunkRow = {
  id: string;
  chunk_index: number;
  document_id: string;
  version_id: string;
  text: string;
  source_excerpt: string;
  extraction_source: string;
  source_location: unknown;
};

type ScopeRow = {
  documentId: string;
  title: string;
  activeVersionId: string | null;
  versionNumber: number | null;
  versionStatus: string | null;
  originalFilename: string | null;
};

const IDENTIFIER_PATTERN = /[A-Za-z0-9]*[0-9][A-Za-z0-9-]*/g;
const HEADER_PREFETCH_LIMIT = 8;

function dedupeDocumentIds(documentIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of documentIds) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function assertRetrievalQuery(query: RetrievalQuery): string {
  const text = query.text.trim();
  if (text.length === 0) {
    throw new AppHttpError(400, "INVALID_RETRIEVAL_QUERY", "Retrieval query text is required");
  }
  if (query.embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new AppHttpError(400, "INVALID_RETRIEVAL_QUERY", "Retrieval embedding has invalid dimension");
  }
  for (const value of query.embedding) {
    if (!Number.isFinite(value)) {
      throw new AppHttpError(400, "INVALID_RETRIEVAL_QUERY", "Retrieval embedding contains non-finite value");
    }
  }
  return text;
}

function resolveCandidateLimit(options?: RetrieveScopedChunksOptions): number {
  if (options?.candidateLimit === undefined) {
    return FINAL_CANDIDATE_LIMIT;
  }
  const limit = options.candidateLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new AppHttpError(400, "INVALID_RETRIEVAL_QUERY", "Retrieval candidate limit is invalid");
  }
  return limit;
}

function extractIdentifiers(text: string): string[] {
  const matches = text.match(IDENTIFIER_PATTERN) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of matches) {
    const key = token.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(token);
  }
  return out;
}

function chunkNeedsHeader(row: ChunkRow, location: z.infer<typeof SourceLocationSchema>): boolean {
  if (authenticCsvHeader(row.source_excerpt, location)) {
    return false;
  }
  if (authenticPipeHeader(row.source_excerpt)) {
    return false;
  }
  return location.kind === "csv" || row.source_excerpt.includes("|");
}

function resolveReadyPairs(scopedIds: readonly string[], scopeRows: readonly ScopeRow[]): ScopePair[] {
  if (scopeRows.length !== scopedIds.length) {
    throw new AppHttpError(404, "NOT_FOUND", "Document not found");
  }
  const byId = new Map(scopeRows.map((row) => [row.documentId, row]));
  const pairs: ScopePair[] = [];
  for (const documentId of scopedIds) {
    const row = byId.get(documentId);
    if (!row) {
      throw new AppHttpError(404, "NOT_FOUND", "Document not found");
    }
    if (!row.activeVersionId || row.versionStatus !== "ready") {
      throw new AppHttpError(409, "SCOPE_NOT_READY", "Document is not ready");
    }
    pairs.push({
      documentId: row.documentId,
      versionId: row.activeVersionId,
      title: row.title,
      versionNumber: row.versionNumber ?? 1,
      originalFilename: row.originalFilename ?? "",
    });
  }
  return pairs;
}

async function explainStatement(db: Db, statement: SQL, disableSeqScan: boolean): Promise<string> {
  return db.transaction(async (tx) => {
    if (disableSeqScan) {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    }
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`);
    const plan = await tx.execute(sql`EXPLAIN (FORMAT TEXT) ${statement}`);
    return plan.rows.map((row) => Object.values(row).join(" ")).join("\n");
  });
}

export async function explainDenseRecallPlan(
  db: Db,
  userId: string,
  documentIds: readonly string[],
  versionIds: readonly string[],
  embeddingLiteral: string,
  disableSeqScan: boolean,
): Promise<string> {
  return explainStatement(
    db,
    denseAnnSelect(userId, documentIds, versionIds, embeddingLiteral),
    disableSeqScan,
  );
}

export async function explainHnswEligibilityProbe(
  db: Db,
  userId: string,
  embeddingLiteral: string,
): Promise<string> {
  return explainStatement(db, hnswEligibilityProbeSelect(userId, embeddingLiteral), true);
}

export async function retrieveScopedChunks(
  userId: string,
  documentIds: readonly string[],
  query: RetrievalQuery,
  db: Db,
  options?: RetrieveScopedChunksOptions,
): Promise<RetrieveScopedChunksResult> {
  if (documentIds.length === 0) {
    throw new AppHttpError(400, "INVALID_SCOPE", "At least one document id is required");
  }
  const queryText = assertRetrievalQuery(query);
  const scopedIds = dedupeDocumentIds(documentIds);
  for (const documentId of scopedIds) {
    requireUuidParam(documentId, "documentId");
  }

  const vectorLiteral = embeddingVectorLiteral(query.embedding);
  const candidateLimit = resolveCandidateLimit(options);
  const includeLegRankings = options?.includeLegRankings === true;
  const widenedCandidates = candidateLimit > FINAL_CANDIDATE_LIMIT;

  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`);

      const scopeRows = await tx
        .select({
          documentId: documents.id,
          title: documents.title,
          activeVersionId: documents.activeVersionId,
          versionNumber: documentVersions.versionNumber,
          versionStatus: documentVersions.status,
          originalFilename: documentVersions.originalFilename,
        })
        .from(documents)
        .leftJoin(
          documentVersions,
          sql`${documentVersions.id} = ${documents.activeVersionId}
            AND ${documentVersions.documentId} = ${documents.id}
            AND ${documentVersions.userId} = ${documents.userId}`,
        )
        .where(and(eq(documents.userId, userId), inArray(documents.id, scopedIds)));

      const pairs = resolveReadyPairs(scopedIds, scopeRows);
      const docIdArray = pairs.map((pair) => pair.documentId);
      const verIdArray = pairs.map((pair) => pair.versionId);

      if (options?.onScopeResolved) {
        await options.onScopeResolved();
      }

      const countResult = await tx.execute<{ count: number }>(sql`
        SELECT COUNT(*)::int AS count
        FROM (
          SELECT adc.id
          FROM active_document_chunks adc
          WHERE ${scopeFilterSql(userId, docIdArray, verIdArray)}
            AND adc.embedding IS NOT NULL
          LIMIT ${EXACT_DENSE_FALLBACK_THRESHOLD + 1}
        ) bounded
      `);
      const citableEmbeddedCount = Number(countResult.rows[0]?.count ?? 0);

      const denseAnn = await tx.execute<{ id: string }>(
        denseAnnSelect(userId, docIdArray, verIdArray, vectorLiteral),
      );
      let denseIds = denseAnn.rows.map((row) => row.id);

      if (
        shouldUseExactDenseFallback(
          citableEmbeddedCount,
          denseIds.length,
          EXACT_DENSE_FALLBACK_THRESHOLD,
        )
      ) {
        const exact = await tx.execute<{ id: string }>(
          denseExactSelect(userId, docIdArray, verIdArray, vectorLiteral),
        );
        denseIds = exact.rows.map((row) => row.id);
      }

      const identifiers = extractIdentifiers(queryText);
      const lexicalIds: string[] = [];

      if (identifiers.length > 0) {
        const identResult = await tx.execute<{ id: string }>(sql`
          SELECT adc.id::text AS id
          FROM active_document_chunks adc
          WHERE ${scopeFilterSql(userId, docIdArray, verIdArray)}
            AND ${sql.join(
              identifiers.map((token) => sql`position(${token.toLowerCase()} in lower(adc.text)) > 0`),
              sql` AND `,
            )}
          ORDER BY adc.id ASC
          LIMIT 25
        `);
        for (const row of identResult.rows) {
          lexicalIds.push(row.id);
        }
      }

      // A savepoint keeps a rejected text query from rolling back the usable vector results.
      const ftsRows = await tx.transaction(async (lexical) => {
        const result = await lexical.execute<{ id: string }>(sql`
          SELECT adc.id::text AS id
          FROM active_document_chunks adc,
            websearch_to_tsquery('english', ${queryText}) query
          WHERE ${scopeFilterSql(userId, docIdArray, verIdArray)}
            AND query::text <> ''
            AND adc.content @@ query
          ORDER BY ts_rank_cd(adc.content, query) DESC, adc.id ASC
          LIMIT 25
        `);
        return result.rows;
      }).catch((error: unknown) => {
        const cause = error instanceof DrizzleQueryError ? error.cause : error;
        if (
          cause instanceof pg.DatabaseError &&
          (cause.code === "54000" || (cause.code === "XX000" && cause.message === "tsquery stack too small"))
        ) {
          return [];
        }
        throw error;
      });

      for (const row of ftsRows) {
        if (lexicalIds.length >= 25) {
          break;
        }
        if (!lexicalIds.includes(row.id)) {
          lexicalIds.push(row.id);
        }
      }

      const scopeDocuments: RetrieveScopedChunksScopeDocument[] = pairs.map((pair) => ({
        documentId: pair.documentId,
        versionId: pair.versionId,
        versionNumber: pair.versionNumber,
      }));
      const legRankings: RetrieveScopedChunksLegRankings | undefined = includeLegRankings
        ? {
            denseIds,
            lexicalIds,
            scope: { documents: scopeDocuments, citableEmbeddedCount },
          }
        : undefined;

      const ranked = rankRetrievalCandidates({ denseIds, lexicalIds, limit: candidateLimit });
      if (ranked.length === 0) {
        return legRankings
          ? { hits: [], headerSources: [], legRankings }
          : { hits: [], headerSources: [] };
      }

      const rankedIds = ranked.map((row) => row.chunkId);
      const chunkRows = await tx.execute<ChunkRow>(sql`
        SELECT id::text AS id, chunk_index, document_id::text, version_id::text,
          text, source_excerpt, extraction_source, source_location
        FROM active_document_chunks
        WHERE user_id = ${userId}
          AND id = ANY(${uuidArray(rankedIds)})
      `);

      const rowById = new Map(chunkRows.rows.map((row) => [row.id, row]));
      const metaByDoc = new Map(pairs.map((pair) => [pair.documentId, pair]));
      const hits: ScopedRetrievalHit[] = [];
      const headerSources: EvidenceHeaderSource[] = [];

      for (const rankedHit of ranked) {
        const row = rowById.get(rankedHit.chunkId);
        if (!row || !row.source_excerpt?.trim()) {
          continue;
        }
        const locationParsed = SourceLocationSchema.safeParse(row.source_location);
        if (!locationParsed.success) {
          continue;
        }
        const extractionParsed = ExtractionSourceSchema.safeParse(row.extraction_source);
        if (!extractionParsed.success) {
          continue;
        }
        const meta = metaByDoc.get(row.document_id);
        if (!meta || meta.versionId !== row.version_id) {
          continue;
        }

        if (chunkNeedsHeader(row, locationParsed.data)) {
          const prior = await tx.execute<{
            source_excerpt: string;
            source_location: unknown;
            document_id: string;
            version_id: string;
          }>(sql`
            SELECT source_excerpt, source_location, document_id::text, version_id::text
            FROM active_document_chunks
            WHERE user_id = ${userId}
              AND document_id = ${row.document_id}::uuid
              AND version_id = ${row.version_id}::uuid
              AND chunk_index < ${row.chunk_index}
              AND source_excerpt IS NOT NULL
              AND btrim(source_excerpt) <> ''
            ORDER BY chunk_index DESC
            LIMIT ${HEADER_PREFETCH_LIMIT}
          `);
          for (const headerRow of prior.rows) {
            const headerLocation = SourceLocationSchema.safeParse(headerRow.source_location);
            if (!headerLocation.success || !headerRow.source_excerpt?.trim()) {
              continue;
            }
            headerSources.push({
              documentId: headerRow.document_id,
              versionId: headerRow.version_id,
              location: headerLocation.data,
              sourceExcerpt: headerRow.source_excerpt,
            });
          }
        }

        hits.push({
          chunkId: row.id,
          documentId: row.document_id,
          versionId: row.version_id,
          versionNumber: meta.versionNumber,
          title: meta.title,
          originalFilename: meta.originalFilename,
          sourceExcerpt: row.source_excerpt,
          retrievalText: row.text,
          location: locationParsed.data,
          extractionSource: extractionParsed.data,
          marker: widenedCandidates ? 0 : rankedHit.marker,
        });
      }

      return legRankings
        ? { hits, headerSources, legRankings }
        : { hits, headerSources };
    },
    { isolationLevel: "repeatable read" },
  );
}
