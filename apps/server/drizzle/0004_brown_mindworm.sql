CREATE TABLE "change_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"source" text NOT NULL,
	"provider" text DEFAULT 'manual' NOT NULL,
	"event_type" text DEFAULT 'manual_sync' NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"dedupe_key" text,
	"delivery_id" text,
	"repository" text DEFAULT '' NOT NULL,
	"branch" text DEFAULT '' NOT NULL,
	"base_ref" text DEFAULT '' NOT NULL,
	"head_ref" text DEFAULT '' NOT NULL,
	"base_commit" text DEFAULT '' NOT NULL,
	"head_commit" text DEFAULT '' NOT NULL,
	"source_ref" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"incoming" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"diff" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"impact" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"baseline_model_id" uuid,
	"applied_model_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"analyzed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "update_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"change_event_id" uuid NOT NULL,
	"case_id" uuid,
	"type" text DEFAULT 'update_case' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"title" text NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"confidence" real DEFAULT 0 NOT NULL,
	"category" text DEFAULT '' NOT NULL,
	"current_version" integer,
	"proposed_case" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"diff" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider" text DEFAULT 'fixture' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"prompt_version" text DEFAULT '' NOT NULL,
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
ALTER TABLE "system_models" ADD COLUMN "raw_spec" text;--> statement-breakpoint
ALTER TABLE "change_events" ADD CONSTRAINT "change_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_events" ADD CONSTRAINT "change_events_baseline_model_id_system_models_id_fk" FOREIGN KEY ("baseline_model_id") REFERENCES "public"."system_models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_events" ADD CONSTRAINT "change_events_applied_model_id_system_models_id_fk" FOREIGN KEY ("applied_model_id") REFERENCES "public"."system_models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_events" ADD CONSTRAINT "change_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_change_event_id_change_events_id_fk" FOREIGN KEY ("change_event_id") REFERENCES "public"."change_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_case_id_test_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."test_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_applied_case_id_test_cases_id_fk" FOREIGN KEY ("applied_case_id") REFERENCES "public"."test_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_proposals" ADD CONSTRAINT "update_proposals_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "change_events_project_dedupe_idx" ON "change_events" USING btree ("project_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "change_events_project_id_idx" ON "change_events" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "change_events_status_idx" ON "change_events" USING btree ("status");--> statement-breakpoint
CREATE INDEX "update_proposals_project_id_idx" ON "update_proposals" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "update_proposals_event_id_idx" ON "update_proposals" USING btree ("change_event_id");--> statement-breakpoint
CREATE INDEX "update_proposals_status_idx" ON "update_proposals" USING btree ("status");