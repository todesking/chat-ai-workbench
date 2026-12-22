-- Custom SQL migration file, put your code below! --
DELETE FROM `generation_raw_chunks`;
--> statement-breakpoint
DELETE FROM `generation_raw`;
--> statement-breakpoint
DELETE FROM `generation_tool_runs`;
--> statement-breakpoint
DELETE FROM `generation_attempts`;
--> statement-breakpoint
DELETE FROM `generation_steps`;
