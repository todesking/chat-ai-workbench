CREATE TABLE `generation_raw_chunks` (
	`generation_id` text NOT NULL,
	`step` integer NOT NULL,
	`seq` integer NOT NULL,
	`chunks` text NOT NULL,
	PRIMARY KEY(`generation_id`, `step`, `seq`),
	FOREIGN KEY (`generation_id`) REFERENCES `generations`(`id`) ON UPDATE no action ON DELETE cascade
);
