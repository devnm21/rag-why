CREATE TABLE "user_chat_hour_quota" (
	"user_id" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"turn_count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_chat_hour_quota" ADD CONSTRAINT "user_chat_hour_quota_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;