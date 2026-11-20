CREATE TABLE "workspace_context" (
	"org_id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
