import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "./database.ts";
import { blobs, type StoredBlob } from "./schema.ts";

// How long an uploaded attachment is kept without a message referring to
// it, so that it survives until the message is sent.
export const UPLOADED_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;

export type PutBlobInput = {
	data: Uint8Array;
	mediaType: string;
	// When the bytes are uploaded as an attachment: protects them from
	// deleteUnreferencedBlobs for UPLOADED_BLOB_GRACE_MS.
	uploadedAt?: number;
};

// Content-addressed by SHA-256; storing the same bytes again changes
// nothing but the upload time.
export function putBlob(db: Db, input: PutBlobInput): string {
	const data = Buffer.from(input.data);
	const hash = createHash("sha256").update(data).digest("hex");
	const insert = db.insert(blobs).values({
		hash,
		mediaType: input.mediaType,
		size: data.byteLength,
		data,
		uploadedAt: input.uploadedAt ?? null,
	});
	if (input.uploadedAt === undefined) {
		insert.onConflictDoNothing({ target: blobs.hash }).run();
	} else {
		insert
			.onConflictDoUpdate({
				target: blobs.hash,
				set: { uploadedAt: input.uploadedAt },
			})
			.run();
	}
	return hash;
}

export function getBlob(db: Db, hash: string): StoredBlob | undefined {
	return db.select().from(blobs).where(eq(blobs.hash, hash)).get();
}

export function hasBlob(db: Db, hash: string): boolean {
	return (
		db
			.select({ hash: blobs.hash })
			.from(blobs)
			.where(eq(blobs.hash, hash))
			.get() !== undefined
	);
}

// Deletes the blobs that no message's content, generation's output or
// project document (its file or extracted text) refers to, and returns how
// many, but for those uploaded less than UPLOADED_BLOB_GRACE_MS before
// `now`. References from the tool cache do not
// count: tools fetch again when a cached blob is gone. Blobs saved by a
// running tool are not referenced until its result is stored, so this must
// not run while generations run.
export function deleteUnreferencedBlobs(
	db: Db,
	options: { now?: number } = {},
): number {
	const uploadedBefore = (options.now ?? Date.now()) - UPLOADED_BLOB_GRACE_MS;
	return db.run(sql`
		DELETE FROM blobs
		WHERE (uploaded_at IS NULL OR uploaded_at <= ${uploadedBefore})
		AND hash NOT IN (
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
