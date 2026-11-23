import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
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
