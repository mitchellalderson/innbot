CREATE TABLE "file_chunks" (
	"file_id" text NOT NULL,
	"idx" integer NOT NULL,
	"start" integer NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_uses" (
	"file_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"pages" integer,
	"text_chars" integer,
	"owner_user_id" text NOT NULL,
	"org_id" text,
	"sha256" text NOT NULL,
	"blob_key" text NOT NULL,
	"text_key" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin" text DEFAULT 'user' NOT NULL,
	"trusted" boolean DEFAULT false NOT NULL,
	"channel_id" text,
	"conversation_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "file_chunks_pk" ON "file_chunks" USING btree ("file_id","idx");--> statement-breakpoint
CREATE UNIQUE INDEX "file_uses_pk" ON "file_uses" USING btree ("file_id","channel_id");--> statement-breakpoint
CREATE INDEX "file_uses_channel" ON "file_uses" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "files_owner_sha" ON "files" USING btree ("owner_user_id","sha256");