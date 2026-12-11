DROP VIEW "public"."active_document_chunks";--> statement-breakpoint
ALTER TABLE "document_chunks" ADD COLUMN "source_excerpt" text;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ingest_claim_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE VIEW "public"."active_document_chunks" AS (
  SELECT
    dc.id,
    dc.chunk_index,
    dc.version_id,
    dc.document_id,
    dc.user_id,
    dc.text,
    dc.source_excerpt,
    dc.extraction_source,
    dc.source_location,
    dc.embedding,
    dc.content,
    dc.created_at
  FROM document_chunks dc
  INNER JOIN documents d
    ON d.id = dc.document_id
    AND d.user_id = dc.user_id
  INNER JOIN document_versions dv
  ON dv.id = d.active_version_id
    AND dv.document_id = d.id
    AND dv.user_id = d.user_id
    AND dv.status = 'ready'
  WHERE dc.version_id = d.active_version_id
);