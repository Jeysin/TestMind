ALTER TABLE "projects" ADD COLUMN "git_sync_status" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "git_sync_error" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "git_sync_at" timestamp with time zone;