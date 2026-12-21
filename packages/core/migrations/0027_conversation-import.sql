ALTER TABLE `conversations` ADD `source_service` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `source_id` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `source_updated_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_source_idx` ON `conversations` (`source_service`,`source_id`);--> statement-breakpoint
ALTER TABLE `messages` ADD `imported_model` text;