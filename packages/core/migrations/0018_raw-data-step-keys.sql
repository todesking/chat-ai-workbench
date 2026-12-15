PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_generation_raw` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`request_body` text NOT NULL,
	PRIMARY KEY(`generation_id`, `step`),
	FOREIGN KEY (`generation_id`,`step`) REFERENCES `generation_steps`(`generation_id`,`step`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_generation_raw`("generation_id", "step", "request_body") SELECT "generation_id", "step", "request_body" FROM `generation_raw`;--> statement-breakpoint
DROP TABLE `generation_raw`;--> statement-breakpoint
ALTER TABLE `__new_generation_raw` RENAME TO `generation_raw`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_generation_raw_chunks` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`seq` integer NOT NULL,
	`chunks` text NOT NULL,
	PRIMARY KEY(`generation_id`, `step`, `seq`),
	FOREIGN KEY (`generation_id`,`step`) REFERENCES `generation_steps`(`generation_id`,`step`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_generation_raw_chunks`("generation_id", "step", "seq", "chunks") SELECT "generation_id", "step", "seq", "chunks" FROM `generation_raw_chunks`;--> statement-breakpoint
DROP TABLE `generation_raw_chunks`;--> statement-breakpoint
ALTER TABLE `__new_generation_raw_chunks` RENAME TO `generation_raw_chunks`;