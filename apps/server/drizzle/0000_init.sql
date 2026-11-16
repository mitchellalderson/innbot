CREATE TABLE "agent_config_versions" (
	"agent_id" text NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"avatar" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"starter" text,
	"archived" boolean DEFAULT false NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"config_version" integer DEFAULT 1 NOT NULL,
	"dm_channel_id" text NOT NULL,
	"role_messages" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"asking_agent_id" text NOT NULL,
	"asking_label" text NOT NULL,
	"tool" text NOT NULL,
	"effect" text NOT NULL,
	"summary" text NOT NULL,
	"reason" text NOT NULL,
	"input" jsonb,
	"account" text,
	"host" text,
	"allowed_scopes" jsonb NOT NULL,
	"taint_note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"answered_scope" text,
	"home_pointer_post_id" text,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_members" (
	"channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"from_channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" text,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"routine_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"slug" text,
	"title" text NOT NULL,
	"instructions" text,
	"agent_id" text,
	"lead_agent_id" text,
	"agent_wakes" boolean DEFAULT false NOT NULL,
	"let_agents_decide" boolean DEFAULT false NOT NULL,
	"working_folder" text,
	"archived" boolean DEFAULT false NOT NULL,
	"last_read_post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_packages" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"active_hash" text,
	"draft_hash" text,
	"last_driver" text,
	"storage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"accounts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_agent_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_packages_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "connector_recordings" (
	"key" text PRIMARY KEY NOT NULL,
	"package_id" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_versions" (
	"package_id" text NOT NULL,
	"hash" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"files" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"kind" text NOT NULL,
	"parent_run_id" text,
	"parent" jsonb,
	"label" text,
	"current_session_id" text,
	"busy" boolean DEFAULT false NOT NULL,
	"active_run_id" text,
	"last_seen_post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"routine_id" text NOT NULL,
	"post_id" text NOT NULL,
	"kind" text NOT NULL,
	"release_at" timestamp with time zone NOT NULL,
	"released" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "grants" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"scope_ref" text,
	"agent_id" text NOT NULL,
	"tool" text NOT NULL,
	"account" text,
	"host" text,
	"input_hash" text NOT NULL,
	"revoked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ledger" (
	"seq" integer PRIMARY KEY NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"actor" text NOT NULL,
	"ref" jsonb,
	"data" jsonb,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" text NOT NULL,
	CONSTRAINT "ledger_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "memories" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"agent_id" text,
	"text" text NOT NULL,
	"unverified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"approval_id" text NOT NULL,
	"run_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"tool" text NOT NULL,
	"summary" text NOT NULL,
	"input" jsonb,
	"status" text DEFAULT 'queued' NOT NULL,
	"note" text,
	"result" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"conversation_id" text,
	"session_id" text,
	"kind" text NOT NULL,
	"author_agent_id" text,
	"author_label" text,
	"text" text NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quote_post_id" text,
	"run_id" text,
	"tainted" boolean DEFAULT false NOT NULL,
	"needs_you" boolean DEFAULT false NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reasoning_ms" integer,
	"client_id" text,
	"hops" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "providers" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"secret_name" text,
	"models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"created_by_agent_id" text,
	"name" text NOT NULL,
	"prompt" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"post_to_channel_id" text NOT NULL,
	"also_send_to" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"initiative" text DEFAULT 'digest' NOT NULL,
	"quiet_hours" jsonb,
	"urgent" boolean DEFAULT false NOT NULL,
	"gate" text,
	"caps" jsonb NOT NULL,
	"autonomy" text,
	"paused" boolean DEFAULT false NOT NULL,
	"paused_reason" text,
	"resumes_at" timestamp with time zone,
	"conversation_id" text NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_slot" text,
	"last_run" jsonb,
	"last_report" text,
	"last_report_tainted" boolean DEFAULT false NOT NULL,
	"webhook_secret_hash" text,
	"gate_state" text,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"config_version" integer NOT NULL,
	"parent_run_id" text,
	"routine_id" text,
	"inngest_run_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"phase" text DEFAULT 'idle' NOT NULL,
	"phase_detail" text,
	"autonomy" text NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"depth" integer DEFAULT 0 NOT NULL,
	"origin" text DEFAULT 'user' NOT NULL,
	"woken_by_agent_id" text,
	"posts_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"error" text,
	"usage" jsonb DEFAULT '{"inputTokens":0,"outputTokens":0,"cacheRead":0,"usd":0}'::jsonb NOT NULL,
	"models_used" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secret_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secrets" (
	"name" text PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"reason" text NOT NULL,
	"summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend" (
	"day" text NOT NULL,
	"key" text NOT NULL,
	"usd" real DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read" integer DEFAULT 0 NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subagent_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"parent_run_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"kind" text NOT NULL,
	"children" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"work_card_id" text NOT NULL,
	"turn" integer NOT NULL,
	"name" text NOT NULL,
	"summary" text NOT NULL,
	"effect" text NOT NULL,
	"input" jsonb,
	"output" text,
	"status" text NOT NULL,
	"untrusted" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "waits" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"description" text NOT NULL,
	"kind" text NOT NULL,
	"spec" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wake_log" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"post_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_cards" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"after_post_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "acv_agent_version" ON "agent_config_versions" USING btree ("agent_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "cm_channel_agent" ON "channel_members" USING btree ("channel_id","agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cv_pkg_hash" ON "connector_versions" USING btree ("package_id","hash");--> statement-breakpoint
CREATE INDEX "conv_channel_agent" ON "conversations" USING btree ("channel_id","agent_id","kind");--> statement-breakpoint
CREATE INDEX "posts_channel" ON "posts" USING btree ("channel_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_client" ON "posts" USING btree ("channel_id","client_id");--> statement-breakpoint
CREATE INDEX "runs_conv" ON "runs" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "runs_status" ON "runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "spend_day_key" ON "spend" USING btree ("day","key");--> statement-breakpoint
CREATE INDEX "tc_run" ON "tool_calls" USING btree ("run_id");