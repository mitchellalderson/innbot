CREATE TABLE "proactive_checks" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proactive_checks_pk" PRIMARY KEY("org_id","user_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "proactive_offers" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"channel_id" text NOT NULL,
	"status" text DEFAULT 'offered' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result_id" text,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_presence" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_brief_day" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_presence_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "proactive_offers_key" ON "proactive_offers" USING btree ("org_id","user_id","kind","key");