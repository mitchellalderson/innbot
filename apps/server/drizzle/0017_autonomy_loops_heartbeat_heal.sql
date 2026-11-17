CREATE TABLE "agent_heartbeats" (
	"org_id" text NOT NULL,
	"agent_id" text PRIMARY KEY NOT NULL,
	"day" text NOT NULL,
	"digest_hash" text NOT NULL,
	"woke_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routine_fixes" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"routine_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"reason" text NOT NULL,
	"diagnosis" text DEFAULT '' NOT NULL,
	"changes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'diagnosing' NOT NULL,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "fail_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "empty_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "waits" ADD COLUMN "origin" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "waits" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "waits" ADD COLUMN "run_id" text;--> statement-breakpoint
CREATE INDEX "routine_fixes_routine" ON "routine_fixes" USING btree ("routine_id");