import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { AppHttpError } from "../http/errors.js";

const uuidSchema = z.string().uuid();
const vectorTextSchema = z.string().regex(/^\[[-+0-9.eE,]+\]$/);

export function uuidArray(ids: readonly string[]): SQL {
  if (ids.length === 0) {
    return sql`ARRAY[]::uuid[]`;
  }
  const checked: SQL[] = [];
  for (const id of ids) {
    const parsed = uuidSchema.safeParse(id);
    if (!parsed.success) {
      throw new AppHttpError(404, "NOT_FOUND", "Document not found");
    }
    checked.push(sql`${parsed.data}::uuid`);
  }
  return sql`ARRAY[${sql.join(checked, sql`, `)}]`;
}

function vectorParam(literal: string): SQL {
  const parsed = vectorTextSchema.safeParse(literal);
  if (!parsed.success) {
    throw new AppHttpError(400, "INVALID_RETRIEVAL_QUERY", "Retrieval embedding contains non-finite value");
  }
  return sql`${parsed.data}::vector`;
}

export function scopeFilterSql(
  userId: string,
  documentIds: readonly string[],
  versionIds: readonly string[],
): SQL {
  return sql`
    adc.user_id = ${userId}
    AND adc.source_excerpt IS NOT NULL
    AND btrim(adc.source_excerpt) <> ''
    AND (adc.document_id, adc.version_id) IN (
      SELECT * FROM unnest(${uuidArray(documentIds)}, ${uuidArray(versionIds)})
    )
  `;
}

export function denseAnnSelect(
  userId: string,
  documentIds: readonly string[],
  versionIds: readonly string[],
  vectorText: string,
): SQL {
  const vector = vectorParam(vectorText);
  return sql`
    WITH ann AS MATERIALIZED (
      SELECT adc.id, adc.embedding <=> ${vector} AS distance
      FROM active_document_chunks adc
      WHERE ${scopeFilterSql(userId, documentIds, versionIds)}
        AND adc.embedding IS NOT NULL
      ORDER BY adc.embedding <=> ${vector}
      LIMIT 25
    )
    SELECT id::text AS id FROM ann ORDER BY distance ASC, id ASC
  `;
}

export function denseExactSelect(
  userId: string,
  documentIds: readonly string[],
  versionIds: readonly string[],
  vectorText: string,
): SQL {
  const vector = vectorParam(vectorText);
  return sql`
    SELECT adc.id::text AS id
    FROM active_document_chunks adc
    WHERE ${scopeFilterSql(userId, documentIds, versionIds)}
      AND adc.embedding IS NOT NULL
    ORDER BY adc.embedding <=> ${vector}, adc.id ASC
    LIMIT 25
  `;
}

export function hnswEligibilityProbeSelect(userId: string, vectorText: string): SQL {
  const vector = vectorParam(vectorText);
  return sql`
    SELECT dc.id::text AS id
    FROM document_chunks dc
    WHERE dc.user_id = ${userId}
      AND dc.embedding IS NOT NULL
    ORDER BY dc.embedding <=> ${vector}
    LIMIT 25
  `;
}
