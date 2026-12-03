CREATE TABLE "training_examples" (
	"org_id" text NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"task" text,
	"agent_id" text,
	"conversation_id" text,
	"run_id" text,
	"turn" integer,
	"teacher" text NOT NULL,
	"hash" text NOT NULL,
	"messages" jsonb NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tool_choice" jsonb,
	"reply" jsonb NOT NULL,
	"usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "training_examples_hash" ON "training_examples" USING btree ("org_id","hash");--> statement-breakpoint
CREATE INDEX "training_examples_run" ON "training_examples" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "training_examples_created" ON "training_examples" USING btree ("org_id","created_at");