ALTER TABLE "projects" ADD COLUMN "repo_url" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "model_config_id" uuid;--> statement-breakpoint
UPDATE "projects" p SET "model_config_id" = mc."id" FROM "model_configs" mc WHERE mc."project_id" = p."id" AND mc."is_default" = true;--> statement-breakpoint
UPDATE "projects" p SET "model_config_id" = (SELECT mc2."id" FROM "model_configs" mc2 WHERE mc2."project_id" = p."id" ORDER BY mc2."created_at" ASC LIMIT 1) WHERE p."model_config_id" IS NULL AND EXISTS (SELECT 1 FROM "model_configs" mc3 WHERE mc3."project_id" = p."id");--> statement-breakpoint
ALTER TABLE "model_configs" DROP CONSTRAINT "model_configs_project_id_projects_id_fk";--> statement-breakpoint
DROP INDEX "model_configs_project_id_idx";--> statement-breakpoint
ALTER TABLE "model_configs" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_model_config_id_model_configs_id_fk" FOREIGN KEY ("model_config_id") REFERENCES "public"."model_configs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
DROP TABLE "requirements";--> statement-breakpoint
DROP TABLE "iterations";
