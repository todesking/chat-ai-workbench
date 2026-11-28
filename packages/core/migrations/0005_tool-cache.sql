CREATE TABLE `tool_cache` (
	`tool` text NOT NULL,
	`key` text NOT NULL,
	`value` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`tool`, `key`)
);
