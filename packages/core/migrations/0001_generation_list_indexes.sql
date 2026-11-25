CREATE INDEX `generations_started_at_idx` ON `generations` (`started_at`);--> statement-breakpoint
CREATE INDEX `generations_conversation_id_started_at_idx` ON `generations` (`conversation_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `messages_generation_id_idx` ON `messages` (`generation_id`);