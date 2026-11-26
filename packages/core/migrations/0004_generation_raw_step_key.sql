PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_generation_raw` (
	`generation_id` text NOT NULL,
	`step` integer DEFAULT 0 NOT NULL,
	`request_body` text NOT NULL,
	`response_chunks` text NOT NULL,
	PRIMARY KEY(`generation_id`, `step`),
	FOREIGN KEY (`generation_id`) REFERENCES `generations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_generation_raw`("generation_id", "step", "request_body", "response_chunks") SELECT "generation_id", "step", "request_body", "response_chunks" FROM `generation_raw`;--> statement-breakpoint
DROP TABLE `generation_raw`;--> statement-breakpoint
ALTER TABLE `__new_generation_raw` RENAME TO `generation_raw`;--> statement-breakpoint
PRAGMA foreign_keys=ON;