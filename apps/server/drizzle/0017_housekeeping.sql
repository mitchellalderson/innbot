CREATE TABLE "doc_reviews" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"doc_id" text NOT NULL,
	"week" text NOT NULL,
	"stale" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"run_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_consolidations" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"group_key" text NOT NULL,
	"week" text NOT NULL,
	"merged" integer DEFAULT 0 NOT NULL,
	"flagged" integer DEFAULT 0 NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "consolidated_into" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "flag" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "flag_note" text;--> statement-breakpoint
CREATE UNIQUE INDEX "doc_reviews_doc_week" ON "doc_reviews" USING btree ("org_id","doc_id","week");--> statement-breakpoint
CREATE UNIQUE INDEX "memcons_group_week" ON "memory_consolidations" USING btree ("org_id","user_id","group_key","week");