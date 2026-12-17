-- Custom SQL migration file, put your code below! --
-- The rebuild of conversations in 0021 dropped its search triggers (0009).
CREATE TRIGGER `conversations_search_ai` AFTER INSERT ON `conversations` WHEN new.title IS NOT NULL BEGIN
	INSERT INTO search_documents(conversation_id, message_id, body)
	VALUES (new.id, NULL, new.title)
	ON CONFLICT(conversation_id) WHERE message_id IS NULL DO UPDATE SET body = excluded.body;
END;
--> statement-breakpoint
CREATE TRIGGER `conversations_search_title_set` AFTER UPDATE OF title ON `conversations` WHEN new.title IS NOT NULL BEGIN
	INSERT INTO search_documents(conversation_id, message_id, body)
	VALUES (new.id, NULL, new.title)
	ON CONFLICT(conversation_id) WHERE message_id IS NULL DO UPDATE SET body = excluded.body;
END;
--> statement-breakpoint
CREATE TRIGGER `conversations_search_title_unset` AFTER UPDATE OF title ON `conversations` WHEN new.title IS NULL BEGIN
	DELETE FROM search_documents WHERE conversation_id = new.id AND message_id IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `conversations_search_ad` AFTER DELETE ON `conversations` BEGIN
	DELETE FROM search_documents WHERE conversation_id = old.id;
END;
