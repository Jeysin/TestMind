ALTER TABLE "environments" ADD COLUMN IF NOT EXISTS "data_policy" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_plans" ADD COLUMN IF NOT EXISTS "fixture_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_plans" ADD COLUMN IF NOT EXISTS "default_data_set_id" uuid;--> statement-breakpoint
ALTER TABLE "test_plans" ADD CONSTRAINT "test_plans_default_data_set_id_test_data_sets_id_fk" FOREIGN KEY ("default_data_set_id") REFERENCES "public"."test_data_sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN IF NOT EXISTS "data_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN IF NOT EXISTS "fixture_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN IF NOT EXISTS "blocked_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "test_suites" ADD COLUMN IF NOT EXISTS "fixture_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_suites" ADD COLUMN IF NOT EXISTS "default_data_set_id" uuid;--> statement-breakpoint
ALTER TABLE "test_suites" ADD CONSTRAINT "test_suites_default_data_set_id_test_data_sets_id_fk" FOREIGN KEY ("default_data_set_id") REFERENCES "public"."test_data_sets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_runs" ADD COLUMN IF NOT EXISTS "fixture_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_runs" ADD COLUMN IF NOT EXISTS "data_plan" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_results" ADD COLUMN IF NOT EXISTS "blocked_reason" jsonb;--> statement-breakpoint
ALTER TABLE "test_results" ADD COLUMN IF NOT EXISTS "data_trace" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" text DEFAULT 'postgres' NOT NULL,
	"config_encrypted" text NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_sources_project_name_idx" ON "data_sources" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_sources_project_id_idx" ON "data_sources" USING btree ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_resource_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"type" text DEFAULT 'static' NOT NULL,
	"validation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_resource_templates" ADD CONSTRAINT "data_resource_templates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_resource_templates" ADD CONSTRAINT "data_resource_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_resource_templates_project_key_idx" ON "data_resource_templates" USING btree ("project_id","key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_resource_templates_project_id_idx" ON "data_resource_templates" USING btree ("project_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_resources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"source_id" uuid,
	"template_id" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"type" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"value_encrypted" text,
	"validation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"cache_ttl_seconds" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_status" text DEFAULT 'unknown' NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_resources" ADD CONSTRAINT "data_resources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_resources" ADD CONSTRAINT "data_resources_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_resources" ADD CONSTRAINT "data_resources_source_id_data_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."data_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_resources" ADD CONSTRAINT "data_resources_template_id_data_resource_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."data_resource_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_resources" ADD CONSTRAINT "data_resources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_resources_environment_name_idx" ON "data_resources" USING btree ("environment_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_resources_project_id_idx" ON "data_resources" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_resources_environment_id_idx" ON "data_resources" USING btree ("environment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_resources_source_id_idx" ON "data_resources" USING btree ("source_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_fixtures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"type" text DEFAULT 'api' NOT NULL,
	"source" text DEFAULT 'human' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provides" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confidence" real DEFAULT 0 NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"validation_report" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_fixtures" ADD CONSTRAINT "data_fixtures_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_fixtures" ADD CONSTRAINT "data_fixtures_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_fixtures" ADD CONSTRAINT "data_fixtures_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_fixtures_project_id_idx" ON "data_fixtures" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_fixtures_project_status_idx" ON "data_fixtures" USING btree ("project_id","status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_fixture_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"change_summary" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_fixture_versions" ADD CONSTRAINT "data_fixture_versions_fixture_id_data_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."data_fixtures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_fixture_versions" ADD CONSTRAINT "data_fixture_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_fixture_versions" ADD CONSTRAINT "data_fixture_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_fixture_versions_fixture_version_idx" ON "data_fixture_versions" USING btree ("fixture_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_fixture_versions_fixture_id_idx" ON "data_fixture_versions" USING btree ("fixture_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fixture_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid,
	"run_id" uuid,
	"result_id" uuid,
	"fixture_id" uuid,
	"fixture_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scope" text DEFAULT 'run' NOT NULL,
	"phase" text NOT NULL,
	"status" text NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"error" text,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "fixture_runs" ADD CONSTRAINT "fixture_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixture_runs" ADD CONSTRAINT "fixture_runs_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixture_runs" ADD CONSTRAINT "fixture_runs_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixture_runs" ADD CONSTRAINT "fixture_runs_fixture_id_data_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."data_fixtures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fixture_runs_run_id_idx" ON "fixture_runs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fixture_runs_project_executed_idx" ON "fixture_runs" USING btree ("project_id","executed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fixture_runs_fixture_id_idx" ON "fixture_runs" USING btree ("fixture_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_seed_scripts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_seed_scripts" ADD CONSTRAINT "data_seed_scripts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_seed_scripts" ADD CONSTRAINT "data_seed_scripts_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_seed_scripts" ADD CONSTRAINT "data_seed_scripts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_seed_scripts" ADD CONSTRAINT "data_seed_scripts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_seed_scripts_project_id_idx" ON "data_seed_scripts" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_seed_scripts_project_status_idx" ON "data_seed_scripts" USING btree ("project_id","status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seed_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid,
	"seed_script_id" uuid,
	"run_id" uuid,
	"status" text NOT NULL,
	"affected_rows" integer DEFAULT 0 NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"executed_by" uuid,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "seed_runs" ADD CONSTRAINT "seed_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seed_runs" ADD CONSTRAINT "seed_runs_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seed_runs" ADD CONSTRAINT "seed_runs_seed_script_id_data_seed_scripts_id_fk" FOREIGN KEY ("seed_script_id") REFERENCES "public"."data_seed_scripts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seed_runs" ADD CONSTRAINT "seed_runs_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seed_runs" ADD CONSTRAINT "seed_runs_executed_by_users_id_fk" FOREIGN KEY ("executed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seed_runs_project_script_idx" ON "seed_runs" USING btree ("project_id","seed_script_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seed_runs_run_id_idx" ON "seed_runs" USING btree ("run_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_cleanup_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid,
	"run_id" uuid,
	"fixture_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "data_cleanup_jobs" ADD CONSTRAINT "data_cleanup_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_cleanup_jobs" ADD CONSTRAINT "data_cleanup_jobs_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_cleanup_jobs" ADD CONSTRAINT "data_cleanup_jobs_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_cleanup_jobs" ADD CONSTRAINT "data_cleanup_jobs_fixture_id_data_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."data_fixtures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_cleanup_jobs_status_scheduled_idx" ON "data_cleanup_jobs" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_cleanup_jobs_project_id_idx" ON "data_cleanup_jobs" USING btree ("project_id");
