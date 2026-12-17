import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "./database.ts";
import { blobs, type StoredBlob } from "./schema.ts";

export type PutBlobInput = {
	data: Uint8Array;
	mediaType: string;
};

// Content-addressed by SHA-256; storing the same bytes again is a no-op.
export function putBlob(db: Db, input: PutBlobInput): string {
	const data = Buffer.from(input.data);
	const hash = createHash("sha256").update(data).digest("hex");
	db.insert(blobs)
		.values({ hash, mediaType: input.mediaType, size: data.byteLength, data })
		.onConflictDoNothing({ target: blobs.hash })
		.run();
	return hash;
}

export function getBlob(db: Db, hash: string): StoredBlob | undefined {
	return db.select().from(blobs).where(eq(blobs.hash, hash)).get();
}

// Deletes the blobs that no message's content, generation's output or
// project document (its file or extracted text) refers to, and returns how
// many. References from the tool cache do not
// count: tools fetch again when a cached blob is gone. Blobs saved by a
// running tool are not referenced until its result is stored, so this must
// not run while generations run.
export function deleteUnreferencedBlobs(db: Db): number {
	return db.run(sql`
		DELETE FROM blobs WHERE hash NOT IN (
			SELECT t.value FROM messages m, json_tree(m.content) t
			WHERE instr(m.content, '"blobHash"') > 0
				AND t.key = 'blobHash' AND t.type = 'text'
			UNION
			SELECT t.value FROM generations g, json_tree(g.output) t
			WHERE instr(g.output, '"blobHash"') > 0
				AND t.key = 'blobHash' AND t.type = 'text'
			UNION
			SELECT file_hash FROM project_documents
			UNION
			SELECT text_hash FROM project_documents
		)
	`).changes;
}
