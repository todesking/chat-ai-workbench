CREATE TABLE `search_documents` (
	`id` integer PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text,
	`body` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_documents_message_id_unique` ON `search_documents` (`message_id`);--> statement-breakpoint
CREATE INDEX `search_documents_conversation_id_idx` ON `search_documents` (`conversation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `search_documents_title_idx` ON `search_documents` (`conversation_id`) WHERE message_id IS NULL;