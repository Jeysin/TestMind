ALTER TABLE "api_endpoints" ADD COLUMN "request_content_type" text;--> statement-breakpoint
ALTER TABLE "api_endpoints" ADD COLUMN "analysis" jsonb DEFAULT '{}'::jsonb NOT NULL;