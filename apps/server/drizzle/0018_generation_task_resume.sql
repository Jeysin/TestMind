ALTER TABLE "generation_tasks" ADD COLUMN IF NOT EXISTS "checkpoint" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "generation_tasks" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;
