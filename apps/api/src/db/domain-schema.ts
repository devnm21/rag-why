import {
  ANSWER_STATUSES,
  DOCUMENT_VERSION_STATUSES,
  EXTRACTION_SOURCES,
  INGEST_STAGES,
} from "@rag/shared";
import { sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  check,
  customType,
  foreignKey,
  ForeignKeyBuilder,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { vector } from "drizzle-orm/pg-core/columns/vector_extension/vector";
import { account, session, user, verification } from "./auth-schema.js";

type ForeignKeyConfig = {
  name: string;
  columns: PgColumn[];
  foreignColumns: PgColumn[];
};

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const documentVersionStatusEnum = pgEnum(
  "document_version_status",
  DOCUMENT_VERSION_STATUSES,
);
export const ingestStageEnum = pgEnum("ingest_stage", INGEST_STAGES);
export const answerStatusEnum = pgEnum("answer_status", ANSWER_STATUSES);
export const extractionSourceEnum = pgEnum("extraction_source", EXTRACTION_SOURCES);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id").notNull(),
    userId: text("user_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    status: documentVersionStatusEnum("status").notNull().default("queued"),
    ingestStage: ingestStageEnum("ingest_stage").notNull().default("queued"),
    blobPath: text("blob_path"),
    sizeBytes: integer("size_bytes"),
    mimeType: text("mime_type"),
    sha256: text("sha256"),
    originalFilename: text("original_filename").notNull().default(""),
    pageCount: integer("page_count"),
    processedPages: integer("processed_pages").notNull().default(0),
    failureMessage: text("failure_message"),
    retryable: boolean("retryable"),
    summary: text("summary"),
    docType: text("doc_type"),
    statedEffectiveDate: text("stated_effective_date"),
    starterQuestions: jsonb("starter_questions"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ingestGeneration: uuid("ingest_generation").notNull().defaultRandom(),
    ingestDispatchedAt: timestamp("ingest_dispatched_at", { withTimezone: true }),
    ingestDispatchDueAt: timestamp("ingest_dispatch_due_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    ingestDispatchAttempts: integer("ingest_dispatch_attempts").notNull().default(0),
    ingestClaimAttempts: integer("ingest_claim_attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  },
  (table) => [
    unique("document_versions_id_document_user_unique").on(
      table.id,
      table.documentId,
      table.userId,
    ),
    unique("document_versions_document_version_unique").on(table.documentId, table.versionNumber),
    index("document_versions_user_document_idx").on(table.userId, table.documentId),
    index("document_versions_ingest_dispatch_recovery_idx")
      .on(table.status, table.ingestDispatchDueAt)
      .where(sql`${table.ingestDispatchedAt} IS NULL`),
    uniqueIndex("document_versions_pending_content_unique")
      .on(table.documentId, table.sha256)
      .where(sql`${table.status} IN ('queued', 'processing')`),
    // Deferred FK builder breaks the circular documents <-> document_versions composite reference.
    new ForeignKeyBuilder(
      (): ForeignKeyConfig => ({
        name: "document_versions_document_user_fk",
        columns: [table.documentId, table.userId],
        foreignColumns: [documents.id, documents.userId],
      }),
      { onDelete: "cascade", onUpdate: "no action" },
    ),
  ],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    filenameStem: text("filename_stem").notNull(),
    activeVersionId: uuid("active_version_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("documents_id_user_id_unique").on(table.id, table.userId),
    foreignKey({
      name: "documents_active_version_fk",
      columns: [table.activeVersionId, table.id, table.userId],
      foreignColumns: [documentVersions.id, documentVersions.documentId, documentVersions.userId],
    }).onDelete("no action"),
  ],
);

export const documentChunks = pgTable(
  "document_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chunkIndex: integer("chunk_index").notNull(),
    versionId: uuid("version_id").notNull(),
    documentId: uuid("document_id").notNull(),
    userId: text("user_id").notNull(),
    text: text("text").notNull(),
    sourceExcerpt: text("source_excerpt"),
    extractionSource: extractionSourceEnum("extraction_source").notNull(),
    sourceLocation: jsonb("source_location").notNull(),
    embedding: vector("embedding", { dimensions: 1536 }),
    content: tsvector("content").generatedAlwaysAs(
      sql`to_tsvector('english', coalesce("document_chunks"."text", ''))`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("document_chunks_user_version_idx").on(table.userId, table.versionId),
    index("document_chunks_embedding_hnsw_idx").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops"),
    ),
    index("document_chunks_content_gin_idx").using("gin", table.content),
    foreignKey({
      name: "document_chunks_version_document_user_fk",
      columns: [table.versionId, table.documentId, table.userId],
      foreignColumns: [documentVersions.id, documentVersions.documentId, documentVersions.userId],
    }).onDelete("cascade"),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("conversations_id_user_id_unique").on(table.id, table.userId)],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations"),
    answerStatus: answerStatusEnum("answer_status"),
    clientTurnKey: uuid("client_turn_key"),
    attemptId: uuid("attempt_id"),
    attemptDeadline: timestamp("attempt_deadline", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "messages_conversation_user_fk",
      columns: [table.conversationId, table.userId],
      foreignColumns: [conversations.id, conversations.userId],
    }).onDelete("cascade"),
    uniqueIndex("messages_user_conversation_turn_user_unique")
      .on(table.userId, table.conversationId, table.clientTurnKey)
      .where(sql`${table.role} = 'user' AND ${table.clientTurnKey} IS NOT NULL`),
    uniqueIndex("messages_user_conversation_turn_assistant_unique")
      .on(table.userId, table.conversationId, table.clientTurnKey)
      .where(sql`${table.role} = 'assistant' AND ${table.clientTurnKey} IS NOT NULL`),
    uniqueIndex("messages_one_running_attempt_per_conversation_unique")
      .on(table.conversationId)
      .where(sql`${table.role} = 'assistant' AND ${table.answerStatus} IS NULL`),
    uniqueIndex("messages_attempt_id_unique")
      .on(table.attemptId)
      .where(sql`${table.attemptId} IS NOT NULL`),
    index("messages_conversation_user_created_idx").on(
      table.conversationId,
      table.userId,
      table.createdAt,
    ),
    check("messages_role_check", sql`${table.role} IN ('user', 'assistant')`),
  ],
);

export const userChatHourQuota = pgTable(
  "user_chat_hour_quota",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    turnCount: integer("turn_count").notNull(),
  },
);

export const blobDeletionJobs = pgTable(
  "blob_deletion_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blobPath: text("blob_path").notNull(),
    reason: text("reason").notNull(),
    versionId: uuid("version_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
  },
  (table) => [
    index("blob_deletion_jobs_recovery_idx").on(table.processedAt, table.dueAt),
    uniqueIndex("blob_deletion_jobs_pending_version_unique")
      .on(table.versionId)
      .where(sql`${table.processedAt} IS NULL AND ${table.versionId} IS NOT NULL`),
  ],
);

export const activeDocumentChunks = pgView("active_document_chunks", {
  id: uuid("id"),
  chunkIndex: integer("chunk_index"),
  versionId: uuid("version_id"),
  documentId: uuid("document_id"),
  userId: text("user_id"),
  text: text("text"),
  sourceExcerpt: text("source_excerpt"),
  extractionSource: extractionSourceEnum("extraction_source"),
  sourceLocation: jsonb("source_location"),
  embedding: vector("embedding", { dimensions: 1536 }),
  content: tsvector("content"),
  createdAt: timestamp("created_at", { withTimezone: true }),
}).as(sql`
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
`);

export const authSchema = {
  user,
  session,
  account,
  verification,
};

export const domainSchema = {
  documents,
  documentVersions,
  documentChunks,
  conversations,
  messages,
  userChatHourQuota,
  blobDeletionJobs,
  activeDocumentChunks,
};

export const schema = { ...authSchema, ...domainSchema };