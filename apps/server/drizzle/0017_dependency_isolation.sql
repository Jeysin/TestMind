ALTER TABLE "environments" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'attached' NOT NULL;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN IF NOT EXISTS "isolation" text DEFAULT 'shared' NOT NULL;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN IF NOT EXISTS "doubles" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN IF NOT EXISTS "blueprint" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dependency_doubles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"template" text DEFAULT 'http_stub' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "dependency_doubles" ADD CONSTRAINT "dependency_doubles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependency_doubles" ADD CONSTRAINT "dependency_doubles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dependency_doubles_project_slug_idx" ON "dependency_doubles" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dependency_doubles_project_id_idx" ON "dependency_doubles" USING btree ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "double_invocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"double_id" uuid,
	"double_slug" text DEFAULT '' NOT NULL,
	"environment_id" uuid,
	"run_id" uuid,
	"kind" text DEFAULT 'stub' NOT NULL,
	"host" text DEFAULT '' NOT NULL,
	"method" text DEFAULT '' NOT NULL,
	"path" text DEFAULT '' NOT NULL,
	"scenario" text DEFAULT '' NOT NULL,
	"fault" text DEFAULT '' NOT NULL,
	"status_code" integer,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"request" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"response" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "double_invocations" ADD CONSTRAINT "double_invocations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "double_invocations" ADD CONSTRAINT "double_invocations_double_id_dependency_doubles_id_fk" FOREIGN KEY ("double_id") REFERENCES "public"."dependency_doubles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "double_invocations" ADD CONSTRAINT "double_invocations_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "double_invocations" ADD CONSTRAINT "double_invocations_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "double_invocations_project_created_idx" ON "double_invocations" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "double_invocations_double_created_idx" ON "double_invocations" USING btree ("double_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "double_invocations_run_idx" ON "double_invocations" USING btree ("run_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "double_drift_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"double_id" uuid NOT NULL,
	"method" text DEFAULT '' NOT NULL,
	"path" text DEFAULT '' NOT NULL,
	"expected" text DEFAULT '' NOT NULL,
	"actual" text DEFAULT '' NOT NULL,
	"sample" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "double_drift_events" ADD CONSTRAINT "double_drift_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "double_drift_events" ADD CONSTRAINT "double_drift_events_double_id_dependency_doubles_id_fk" FOREIGN KEY ("double_id") REFERENCES "public"."dependency_doubles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "double_drift_events_project_created_idx" ON "double_drift_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "double_drift_events_double_idx" ON "double_drift_events" USING btree ("double_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "environment_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"run_id" uuid,
	"status" text DEFAULT 'starting' NOT NULL,
	"isolation" text DEFAULT 'ephemeral' NOT NULL,
	"trigger" text DEFAULT 'run' NOT NULL,
	"network" text DEFAULT '' NOT NULL,
	"containers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"endpoints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "environment_sessions" ADD CONSTRAINT "environment_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_sessions" ADD CONSTRAINT "environment_sessions_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_sessions" ADD CONSTRAINT "environment_sessions_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "environment_sessions_project_created_idx" ON "environment_sessions" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "environment_sessions_env_idx" ON "environment_sessions" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "environment_sessions_status_idx" ON "environment_sessions" USING btree ("status");
