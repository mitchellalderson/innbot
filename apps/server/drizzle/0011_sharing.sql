CREATE TABLE "agent_access" (
	"org_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"principal_type" text NOT NULL,
	"principal_id" text NOT NULL,
	"level" text DEFAULT 'use' NOT NULL,
	"granted_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_access_pk" PRIMARY KEY("org_id","agent_id","principal_type","principal_id")
);
--> statement-breakpoint
CREATE TABLE "channel_people" (
	"org_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"invited_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_people_pk" PRIMARY KEY("org_id","channel_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "author_user_id" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "mention_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "channel_people_user" ON "channel_people" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_dm_per_user" ON "channels" USING btree ("org_id","owner_user_id","agent_id") WHERE kind = 'dm';--> statement-breakpoint
-- Until now every user post was written by its channel's owner.
UPDATE "posts" SET "author_user_id" = "channels"."owner_user_id"
  FROM "channels" WHERE "posts"."channel_id" = "channels"."id" AND "posts"."kind" = 'user' AND "posts"."author_user_id" IS NULL;
