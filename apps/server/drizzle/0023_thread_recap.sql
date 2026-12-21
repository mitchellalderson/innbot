ALTER TABLE "conversations" ADD COLUMN "needs_recap" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- inngest 4.28 keeps threads in a new place, so every existing conversation starts without its model history.
UPDATE "conversations" SET "needs_recap" = true;
