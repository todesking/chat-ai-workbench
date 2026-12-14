import { createHash } from "node:crypto";
import * as z from "zod";
import { RepositoryError } from "./errors.ts";

// Keyset pagination cursor: the sort key and id of the last row on a page.
export type PageCursor = { key: number; id: string };

// What decides the rows and the order of a list: the list's name and its
// filters, as JSON values. A cursor is only valid with the conditions it was
// made with.
export type CursorConditions = readonly [list: string, ...filters: unknown[]];

const CursorSchema = z.tuple([
	z.number().int(),
	z.string().min(1),
	z.string().min(1),
]);

// Hashed so that long conditions, such as a search query, keep cursors short.
function fingerprint(conditions: CursorConditions): string {
	return createHash("sha256")
		.update(JSON.stringify(conditions))
		.digest("base64url")
		.slice(0, 16);
}

export function encodeCursor(
	cursor: PageCursor,
	conditions: CursorConditions,
): string {
	return Buffer.from(
		JSON.stringify([cursor.key, cursor.id, fingerprint(conditions)]),
	).toString("base64url");
}

export function decodeCursor(
	cursor: string,
	conditions: CursorConditions,
): PageCursor {
	const [key, id, madeWith] = parseCursor(cursor);
	if (madeWith !== fingerprint(conditions)) {
		throw new RepositoryError(
			"invalid_cursor",
			"the cursor was made with other list conditions",
		);
	}
	return { key, id };
}

function parseCursor(cursor: string): z.infer<typeof CursorSchema> {
	try {
		return CursorSchema.parse(
			JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
		);
	} catch {
		throw new RepositoryError("invalid_cursor", "invalid cursor");
	}
}

export function checkPageSize(limit: number): void {
	if (!Number.isInteger(limit) || limit < 1) {
		throw new RangeError("limit must be a positive integer");
	}
}
