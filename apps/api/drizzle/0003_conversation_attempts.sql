ALTER TABLE "messages" ADD COLUMN "client_turn_key" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_role_check" CHECK (role IN ('user', 'assistant'));--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "attempt_deadline" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_user_conversation_turn_user_unique" ON "messages" USING btree ("user_id","conversation_id","client_turn_key") WHERE "messages"."role" = 'user' AND "messages"."client_turn_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_user_conversation_turn_assistant_unique" ON "messages" USING btree ("user_id","conversation_id","client_turn_key") WHERE "messages"."role" = 'assistant' AND "messages"."client_turn_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_one_running_attempt_per_conversation_unique" ON "messages" USING btree ("conversation_id") WHERE "messages"."role" = 'assistant' AND "messages"."answer_status" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_attempt_id_unique" ON "messages" USING btree ("attempt_id") WHERE "messages"."attempt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_conversation_user_created_idx" ON "messages" USING btree ("conversation_id","user_id","created_at");