CREATE TABLE "connection_offers" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"run_id" text,
	"app" text NOT NULL,
	"app_key" text NOT NULL,
	"reason" text NOT NULL,
	"route" text NOT NULL,
	"status" text DEFAULT 'offered' NOT NULL,
	"choice" text,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "role_summary" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "role_summary_hash" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "target" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "suggest_always" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "reply_rule" text;--> statement-breakpoint
ALTER TABLE "grants" ADD COLUMN "target" text;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_offers_once" ON "connection_offers" USING btree ("org_id","conversation_id","app_key");