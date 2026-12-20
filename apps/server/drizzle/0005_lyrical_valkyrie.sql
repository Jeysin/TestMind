CREATE TABLE "perf_baselines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"scenario_version" integer DEFAULT 1 NOT NULL,
	"environment_id" uuid,
	"run_id" uuid,
	"name" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"activated_by" uuid,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "perf_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scenario_id" uuid,
	"scenario_name" text DEFAULT '' NOT NULL,
	"scenario_version" integer DEFAULT 1 NOT NULL,
	"environment_id" uuid,
	"name" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"script_snapshot" text DEFAULT '' NOT NULL,
	"load_profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"passed_thresholds" boolean,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"time_series" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"threshold_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"baseline_comparison" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ai_interpretation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"artifacts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "perf_scenarios" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"template" text DEFAULT 'ramp' NOT NULL,
	"target_endpoints" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"load_profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"script" text DEFAULT '' NOT NULL,
	"script_language" text DEFAULT 'js' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"model_id" uuid,
	"confidence" real DEFAULT 0 NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_scenario_id_perf_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."perf_scenarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_run_id_perf_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."perf_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_baselines" ADD CONSTRAINT "perf_baselines_activated_by_users_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_runs" ADD CONSTRAINT "perf_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_runs" ADD CONSTRAINT "perf_runs_scenario_id_perf_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."perf_scenarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_runs" ADD CONSTRAINT "perf_runs_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_runs" ADD CONSTRAINT "perf_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_scenarios" ADD CONSTRAINT "perf_scenarios_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_scenarios" ADD CONSTRAINT "perf_scenarios_model_id_model_configs_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."model_configs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perf_scenarios" ADD CONSTRAINT "perf_scenarios_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "perf_baselines_project_id_idx" ON "perf_baselines" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "perf_baselines_scenario_id_idx" ON "perf_baselines" USING btree ("scenario_id");--> statement-breakpoint
CREATE INDEX "perf_baselines_status_idx" ON "perf_baselines" USING btree ("status");--> statement-breakpoint
CREATE INDEX "perf_runs_project_id_idx" ON "perf_runs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "perf_runs_scenario_id_idx" ON "perf_runs" USING btree ("scenario_id");--> statement-breakpoint
CREATE INDEX "perf_runs_status_idx" ON "perf_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "perf_scenarios_project_id_idx" ON "perf_scenarios" USING btree ("project_id");