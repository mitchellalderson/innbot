-- Accounts and orgs, phase 1 (docs/research/accounts-and-orgs.md §10). Adopts every existing row into the
-- personal workspace ws_local of the implicit user usr_local. Nothing is rewritten except: files owned by
-- "local" move to usr_local, and ledger rows are marked format 1 (their hashes are unchanged).
CREATE TABLE "memberships" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"seeded_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "user_settings_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"clerk_user_id" text,
	"email" text,
	"name" text,
	"image_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_clerk_user_id_unique" UNIQUE("clerk_user_id")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"clerk_org_id" text,
	"personal_user_id" text,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_clerk_org_id_unique" UNIQUE("clerk_org_id"),
	CONSTRAINT "workspaces_personal_user_id_unique" UNIQUE("personal_user_id")
);
--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_slug_unique";--> statement-breakpoint
ALTER TABLE "connector_packages" DROP CONSTRAINT "connector_packages_name_unique";--> statement-breakpoint
ALTER TABLE "docs" DROP CONSTRAINT "docs_slug_unique";--> statement-breakpoint
ALTER TABLE "ledger" DROP CONSTRAINT "ledger_id_unique";--> statement-breakpoint
DROP INDEX "spend_day_key";--> statement-breakpoint
DROP INDEX "files_owner_sha";--> statement-breakpoint
ALTER TABLE "connector_recordings" DROP CONSTRAINT "connector_recordings_pkey";--> statement-breakpoint
UPDATE "files" SET "org_id" = 'ws_local' WHERE "org_id" IS NULL;--> statement-breakpoint
UPDATE "files" SET "owner_user_id" = 'usr_local' WHERE "owner_user_id" = 'local';--> statement-breakpoint
ALTER TABLE "files" ALTER COLUMN "org_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" DROP CONSTRAINT "ledger_pkey";--> statement-breakpoint
ALTER TABLE "providers" DROP CONSTRAINT "providers_pkey";--> statement-breakpoint
ALTER TABLE "secrets" DROP CONSTRAINT "secrets_pkey";--> statement-breakpoint
ALTER TABLE "agent_config_versions" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "owner_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "initiator_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_suggestions" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "owner_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_packages" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_recordings" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_versions" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "docs" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "docs" ADD COLUMN "owner_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "file_chunks" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "file_uses" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "grants" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "grants" ADD COLUMN "granted_by_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "format" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "actor_user_id" text;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "initiator_user_id" text;--> statement-breakpoint
ALTER TABLE "ledger" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "initiator_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "routine_watches" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "owner_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "initiator_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_requests" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_requests" ADD COLUMN "initiator_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "secrets" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "secrets" ADD COLUMN "owner_user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "spend" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "spend" ADD COLUMN "user_id" text DEFAULT 'usr_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "subagent_batches" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "waits" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "wake_log" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_cards" ADD COLUMN "org_id" text DEFAULT 'ws_local' NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "connector_recordings" ADD CONSTRAINT "connector_recordings_pk" PRIMARY KEY("org_id","key");--> statement-breakpoint
ALTER TABLE "providers" ADD CONSTRAINT "providers_pk" PRIMARY KEY("org_id","user_id","id");--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_pk" PRIMARY KEY("org_id","owner_user_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_org_owner_slug" ON "agents" USING btree ("org_id","owner_user_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "cp_org_name" ON "connector_packages" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "docs_org_owner_slug" ON "docs" USING btree ("org_id","owner_user_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_org_seq" ON "ledger" USING btree ("org_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "spend_org_user_day_key" ON "spend" USING btree ("org_id","user_id","day","key");--> statement-breakpoint
CREATE INDEX "files_owner_sha" ON "files" USING btree ("org_id","owner_user_id","sha256");--> statement-breakpoint
UPDATE "ledger" SET "format" = 1;--> statement-breakpoint
INSERT INTO "users" ("id", "name") VALUES ('usr_local', 'You') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "workspaces" ("id", "personal_user_id", "name") VALUES ('ws_local', 'usr_local', 'Personal') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "memberships" ("workspace_id", "user_id", "role", "seeded_at")
  SELECT 'ws_local', 'usr_local', 'owner', CASE WHEN EXISTS (SELECT 1 FROM "agents") THEN now() END
  ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "user_settings" ("org_id", "user_id", "value") SELECT 'ws_local', 'usr_local', "value" FROM "settings" WHERE "id" = 1 ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "agent_config_versions" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "owner_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "approvals" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "approvals" ALTER COLUMN "initiator_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channel_members" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channel_suggestions" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "owner_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "connector_packages" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "connector_recordings" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "connector_versions" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "doc_versions" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "docs" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "docs" ALTER COLUMN "owner_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "file_chunks" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "file_uses" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "grants" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "grants" ALTER COLUMN "granted_by_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "ledger" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "memories" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "memories" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "outbox" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "outbox" ALTER COLUMN "initiator_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "posts" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "providers" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "providers" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "routine_watches" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "owner_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "initiator_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "secret_requests" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "secret_requests" ALTER COLUMN "initiator_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "secrets" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "secrets" ALTER COLUMN "owner_user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "spend" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "spend" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "subagent_batches" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "tool_calls" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "waits" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "wake_log" ALTER COLUMN "org_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "work_cards" ALTER COLUMN "org_id" DROP DEFAULT;
