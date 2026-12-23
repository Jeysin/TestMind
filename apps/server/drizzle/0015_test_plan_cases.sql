CREATE TABLE "test_plan_cases" (
	"plan_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_plan_cases_plan_id_case_id_pk" PRIMARY KEY("plan_id","case_id")
);
--> statement-breakpoint
ALTER TABLE "test_plan_cases" ADD CONSTRAINT "test_plan_cases_plan_id_test_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."test_plans"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "test_plan_cases" ADD CONSTRAINT "test_plan_cases_case_id_test_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."test_cases"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "test_plan_cases_case_id_idx" ON "test_plan_cases" USING btree ("case_id");
--> statement-breakpoint
INSERT INTO "test_plan_cases" ("plan_id", "case_id")
SELECT "plan_id", "id"
FROM "test_cases"
WHERE "plan_id" IS NOT NULL
ON CONFLICT ("plan_id", "case_id") DO NOTHING;
--> statement-breakpoint
ALTER TABLE "test_cases" DROP COLUMN "plan_id";
--> statement-breakpoint
ALTER TABLE "test_runs" ADD COLUMN "plan_id" uuid;
--> statement-breakpoint
ALTER TABLE "test_runs" ADD COLUMN "plan_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_plan_id_test_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."test_plans"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "test_runs_plan_id_idx" ON "test_runs" USING btree ("plan_id");
--> statement-breakpoint
ALTER TABLE "test_results" ADD COLUMN "case_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL;
