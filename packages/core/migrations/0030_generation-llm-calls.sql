CREATE TABLE `generation_attempts` (
	`generation_id` text NOT NULL,
	`call` integer NOT NULL,
	`attempt` integer NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` integer,
	`error` text,
	PRIMARY KEY(`generation_id`, `call`, `attempt`),
	FOREIGN KEY (`generation_id`,`call`) REFERENCES `generation_llm_calls`(`generation_id`,`call`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_llm_calls` (
	`generation_id` text NOT NULL,
	`call` integer NOT NULL,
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
	`output_start` integer NOT NULL,
	`output_end` integer,
	`context` text NOT NULL,
	PRIMARY KEY(`generation_id`, `call`),
	FOREIGN KEY (`generation_id`) REFERENCES `generations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_requests` (
	`generation_id` text NOT NULL,
	`call` integer NOT NULL,
	`request_body` text NOT NULL,
	PRIMARY KEY(`generation_id`, `call`),
	FOREIGN KEY (`generation_id`,`call`) REFERENCES `generation_llm_calls`(`generation_id`,`call`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_response_chunks` (
	`generation_id` text NOT NULL,
	`call` integer NOT NULL,
	`attempt` integer NOT NULL,
	`seq` integer NOT NULL,
	`chunks` text NOT NULL,
	PRIMARY KEY(`generation_id`, `call`, `attempt`, `seq`),
	FOREIGN KEY (`generation_id`,`call`,`attempt`) REFERENCES `generation_attempts`(`generation_id`,`call`,`attempt`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_tool_runs` (
	`generation_id` text NOT NULL,
	`seq` integer NOT NULL,
	`call` integer,
	`tool_call_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`call_part` integer NOT NULL,
	`result_part` integer,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`is_error` integer,
	PRIMARY KEY(`generation_id`, `seq`),
	FOREIGN KEY (`generation_id`) REFERENCES `generations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`generation_id`,`call`) REFERENCES `generation_llm_calls`(`generation_id`,`call`) ON UPDATE no action ON DELETE cascade
);
