-- Custom SQL migration file, put your code below! --
CREATE VIRTUAL TABLE `project_document_fts` USING fts5(body, content='project_document_chunks', content_rowid='id', tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER `project_document_chunks_ai` AFTER INSERT ON `project_document_chunks` BEGIN
	INSERT INTO project_document_fts(rowid, body) VALUES (new.id, new.body);
END;
--> statement-breakpoint
CREATE TRIGGER `project_document_chunks_ad` AFTER DELETE ON `project_document_chunks` BEGIN
	INSERT INTO project_document_fts(project_document_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;
--> statement-breakpoint
CREATE TRIGGER `project_document_chunks_au` AFTER UPDATE ON `project_document_chunks` BEGIN
	INSERT INTO project_document_fts(project_document_fts, rowid, body) VALUES ('delete', old.id, old.body);
	INSERT INTO project_document_fts(rowid, body) VALUES (new.id, new.body);
END;
