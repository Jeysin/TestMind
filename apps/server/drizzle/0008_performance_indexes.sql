CREATE INDEX "audit_logs_project_created_idx" ON "audit_logs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "change_events_project_created_idx" ON "change_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "defects_project_updated_idx" ON "defects" USING btree ("project_id","updated_at");--> statement-breakpoint
CREATE INDEX "generation_tasks_project_created_idx" ON "generation_tasks" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "test_cases_project_type_idx" ON "test_cases" USING btree ("project_id","type");--> statement-breakpoint
CREATE INDEX "test_cases_project_created_idx" ON "test_cases" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "test_results_case_executed_idx" ON "test_results" USING btree ("case_id","executed_at");--> statement-breakpoint
CREATE INDEX "test_runs_project_created_idx" ON "test_runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "ui_heal_events_case_created_idx" ON "ui_heal_events" USING btree ("case_id","created_at");