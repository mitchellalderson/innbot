CREATE TABLE "connector_test_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"package_id" text NOT NULL,
	"hash" text NOT NULL,
	"tool" text NOT NULL,
	"input" jsonb,
	"ok" boolean NOT NULL,
	"output" text NOT NULL,
	"logs" jsonb NOT NULL,
	"calls" jsonb NOT NULL,
	"driver" text NOT NULL,
	"replayed" boolean NOT NULL,
	"duration_ms" integer NOT NULL,
	"by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ctr_pkg_hash" ON "connector_test_runs" USING btree ("package_id","hash");