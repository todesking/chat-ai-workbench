PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`seen_at` integer,
	`active_leaf_id` text,
	`default_settings` text,
	`project_id` text,
	FOREIGN KEY (`active_leaf_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_conversations`("id", "title", "created_at", "updated_at", "deleted_at", "seen_at", "active_leaf_id", "default_settings", "project_id") SELECT "id", "title", "created_at", "updated_at", "deleted_at", "seen_at", "active_leaf_id", "default_settings", "project_id" FROM `conversations`;--> statement-breakpoint
DROP TABLE `conversations`;--> statement-breakpoint
ALTER TABLE `__new_conversations` RENAME TO `conversations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `conversations_updated_at_idx` ON `conversations` (`updated_at`);--> statement-breakpoint
CREATE INDEX `conversations_project_id_updated_at_idx` ON `conversations` (`project_id`,`updated_at`);