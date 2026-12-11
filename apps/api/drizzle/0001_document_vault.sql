ALTER TABLE "blob_deletion_jobs" ADD COLUMN "version_id" uuid;--> statement-breakpoint
ALTER TABLE "blob_deletion_jobs" ADD COLUMN "due_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "blob_deletion_jobs" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ingest_generation" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ingest_dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ingest_dispatch_due_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ingest_dispatch_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "original_filename" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "blob_deletion_jobs_recovery_idx" ON "blob_deletion_jobs" USING btree ("processed_at","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "blob_deletion_jobs_pending_version_unique" ON "blob_deletion_jobs" USING btree ("version_id") WHERE "blob_deletion_jobs"."processed_at" IS NULL AND "blob_deletion_jobs"."version_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_versions_ingest_dispatch_recovery_idx" ON "document_versions" USING btree ("status","ingest_dispatch_due_at") WHERE "document_versions"."ingest_dispatched_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "document_versions_pending_content_unique" ON "document_versions" USING btree ("document_id","sha256") WHERE "document_versions"."status" IN ('queued', 'processing');