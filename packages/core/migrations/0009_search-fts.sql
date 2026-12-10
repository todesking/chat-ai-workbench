-- Custom SQL migration file, put your code below! --
CREATE VIRTUAL TABLE `search_fts` USING fts5(body, content='search_documents', content_rowid='id', tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER `search_documents_ai` AFTER INSERT ON `search_documents` BEGIN
	INSERT INTO search_fts(rowid, body) VALUES (new.id, new.body);
END;
--> statement-breakpoint
CREATE TRIGGER `search_documents_ad` AFTER DELETE ON `search_documents` BEGIN
	INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;
--> statement-breakpoint
CREATE TRIGGER `search_documents_au` AFTER UPDATE ON `search_documents` BEGIN
	INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.id, old.body);
	INSERT INTO search_fts(rowid, body) VALUES (new.id, new.body);
END;
--> statement-breakpoint
INSERT INTO search_documents(conversation_id, message_id, body)
SELECT id, NULL, title FROM conversations WHERE title IS NOT NULL;
--> statement-breakpoint
INSERT INTO search_documents(conversation_id, message_id, body)
SELECT m.conversation_id, m.id, (
	SELECT coalesce(group_concat(json_extract(value, '$.text'), char(10) ORDER BY key), '')
	FROM json_each(m.content) WHERE json_extract(value, '$.type') = 'text'
) FROM messages m;
--> statement-breakpoint
CREATE TRIGGER `messages_search_ai` AFTER INSERT ON `messages` BEGIN
	INSERT INTO search_documents(conversation_id, message_id, body)
	VALUES (new.conversation_id, new.id, (
		SELECT coalesce(group_concat(json_extract(value, '$.text'), char(10) ORDER BY key), '')
		FROM json_each(new.content) WHERE json_extract(value, '$.type') = 'text'
	))
	ON CONFLICT(message_id) DO UPDATE SET body = excluded.body;
END;
--> statement-breakpoint
CREATE TRIGGER `messages_search_au` AFTER UPDATE OF content ON `messages` BEGIN
	INSERT INTO search_documents(conversation_id, message_id, body)
	VALUES (new.conversation_id, new.id, (
		SELECT coalesce(group_concat(json_extract(value, '$.text'), char(10) ORDER BY key), '')
		FROM json_each(new.content) WHERE json_extract(value, '$.type') = 'text'
	))
	ON CONFLICT(message_id) DO UPDATE SET body = excluded.body;
END;
--> statement-breakpoint
CREATE TRIGGER `messages_search_ad` AFTER DELETE ON `messages` BEGIN
	DELETE FROM search_documents WHERE message_id = old.id;
END;
--> statement-breakpoint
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
