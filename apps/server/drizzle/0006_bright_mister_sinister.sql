CREATE TABLE "ui_heal_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid,
	"result_id" uuid,
	"case_id" uuid,
	"case_version" integer DEFAULT 1 NOT NULL,
	"step_index" integer DEFAULT 0 NOT NULL,
	"step_action" text DEFAULT '' NOT NULL,
	"layer" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'healed' NOT NULL,
	"kind" text DEFAULT 'locator' NOT NULL,
	"old_locator" jsonb,
	"new_locator" jsonb,
	"confidence" real DEFAULT 0 NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"guardrail" text DEFAULT '' NOT NULL,
	"strategy_detail" text DEFAULT '' NOT NULL,
	"verification" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshot_key" text DEFAULT '' NOT NULL,
	"aria_key" text DEFAULT '' NOT NULL,
	"dom_key" text DEFAULT '' NOT NULL,
	"screenshot_key" text DEFAULT '' NOT NULL,
	"provider" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"prompt_version" text DEFAULT '' NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ui_heal_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid,
	"case_version" integer DEFAULT 1 NOT NULL,
	"run_id" uuid,
	"result_id" uuid,
	"heal_event_id" uuid,
	"kind" text DEFAULT 'locator' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"step_index" integer DEFAULT 0 NOT NULL,
	"step_action" text DEFAULT '' NOT NULL,
	"title" text NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"confidence" real DEFAULT 0 NOT NULL,
	"layer" integer DEFAULT 0 NOT NULL,
	"old_locator" jsonb,
	"new_locator" jsonb,
	"proposed_change" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"snapshot_key" text DEFAULT '' NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"auto_applied" boolean DEFAULT false NOT NULL,
	"provider" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"applied_case_id" uuid,
	"applied_version" integer,
	"created_by" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "platform" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "heal_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "consecutive_heal_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "ui_health_status" text DEFAULT 'healthy' NOT NULL;--> statement-breakpoint
ALTER TABLE "test_cases" ADD COLUMN "last_healed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "test_results" ADD COLUMN "healed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "test_results" ADD COLUMN "heal_records" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ui_heal_events" ADD CONSTRAINT "ui_heal_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_events" ADD CONSTRAINT "ui_heal_events_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_events" ADD CONSTRAINT "ui_heal_events_case_id_test_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."test_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_case_id_test_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."test_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_run_id_test_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."test_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_heal_event_id_ui_heal_events_id_fk" FOREIGN KEY ("heal_event_id") REFERENCES "public"."ui_heal_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_applied_case_id_test_cases_id_fk" FOREIGN KEY ("applied_case_id") REFERENCES "public"."test_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_heal_proposals" ADD CONSTRAINT "ui_heal_proposals_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ui_heal_events_project_id_idx" ON "ui_heal_events" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "ui_heal_events_case_id_idx" ON "ui_heal_events" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "ui_heal_events_run_id_idx" ON "ui_heal_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "ui_heal_proposals_project_id_idx" ON "ui_heal_proposals" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "ui_heal_proposals_case_id_idx" ON "ui_heal_proposals" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "ui_heal_proposals_status_idx" ON "ui_heal_proposals" USING btree ("status");