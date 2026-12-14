CREATE TABLE `generation_attempts` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`attempt` integer NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` integer,
	`error` text,
	PRIMARY KEY(`generation_id`, `step`, `attempt`),
	FOREIGN KEY (`generation_id`,`step`) REFERENCES `generation_steps`(`generation_id`,`step`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_steps` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`finish_reason` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`total_tokens` integer,
	`reasoning_tokens` integer,
	`cached_input_tokens` integer,
	`cache_write_input_tokens` integer,
	`provider_usage` text,
	PRIMARY KEY(`generation_id`, `step`),
	FOREIGN KEY (`generation_id`) REFERENCES `generations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_tool_runs` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`position` integer NOT NULL,
	`tool_call_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`is_error` integer,
	PRIMARY KEY(`generation_id`, `step`, `position`),
	FOREIGN KEY (`generation_id`,`step`) REFERENCES `generation_steps`(`generation_id`,`step`) ON UPDATE no action ON DELETE cascade
);
