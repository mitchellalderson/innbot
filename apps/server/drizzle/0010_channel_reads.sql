CREATE TABLE "channel_reads" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"last_read_post_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_reads_pk" PRIMARY KEY("org_id","user_id","channel_id")
);
--> statement-breakpoint
-- Unread becomes per user: the one marker each channel had moves to its owner's row (usr_local for
-- data adopted in 0009, so the first user to sign in keeps their unread state).
INSERT INTO "channel_reads" ("org_id", "user_id", "channel_id", "last_read_post_id")
  SELECT "org_id", "owner_user_id", "id", "last_read_post_id" FROM "channels" WHERE "last_read_post_id" IS NOT NULL
  ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "channels" DROP COLUMN "last_read_post_id";