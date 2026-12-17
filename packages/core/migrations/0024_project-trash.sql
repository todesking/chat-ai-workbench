ALTER TABLE `conversations` ADD `deleted_with_project` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `deleted_at` integer;