DROP INDEX `messages_generation_id_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `messages_generation_id_idx` ON `messages` (`generation_id`);--> statement-breakpoint
ALTER TABLE `messages` DROP COLUMN `status`;