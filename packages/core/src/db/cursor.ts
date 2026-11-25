import * as z from "zod";
import { RepositoryError } from "./errors.ts";

// Keyset pagination cursor: the sort key and id of the last row on a page.
export type PageCursor = { key: number; id: string };

const CursorSchema = z.tuple([z.number().int(), z.string().min(1)]);

export function encodeCursor(cursor: PageCursor): string {
	return Buffer.from(JSON.stringify([cursor.key, cursor.id])).toString(
		"base64url",
	);
}

export function decodeCursor(cursor: string): PageCursor {
	try {
		const [key, id] = CursorSchema.parse(
			JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
		);
		return { key, id };
	} catch {
		throw new RepositoryError("invalid_cursor", "invalid cursor");
	}
}

export function checkPageSize(limit: number): void {
	if (!Number.isInteger(limit) || limit < 1) {
		throw new RangeError("limit must be a positive integer");
	}
}
