import { createHash } from "node:crypto";
import { and, eq, lt, or, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import * as z from "zod";
import { RepositoryError } from "./errors.ts";

// Keyset pagination cursor: the sort key and id of the last row on a page.
type PageCursor = { key: number; id: string };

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

function encodeCursor(
	cursor: PageCursor,
	conditions: CursorConditions,
): string {
	return Buffer.from(
		JSON.stringify([cursor.key, cursor.id, fingerprint(conditions)]),
	).toString("base64url");
}

function decodeCursor(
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

// Selects the rows after the cursor in a list ordered by the sort column, then
// the id, both descending. undefined without a cursor.
export function afterCursor(
	sortColumn: SQLiteColumn,
	idColumn: SQLiteColumn,
	cursor: string | undefined,
	conditions: CursorConditions,
): SQL | undefined {
	if (cursor === undefined) return undefined;
	const { key, id } = decodeCursor(cursor, conditions);
	return or(lt(sortColumn, key), and(eq(sortColumn, key), lt(idColumn, id)));
}

// Makes a page of rows read with a limit of `limit + 1`, where the extra row
// tells that there is a next page.
export function toPage<T extends { id: string }>(
	rows: readonly T[],
	limit: number,
	conditions: CursorConditions,
	sortKey: (row: T) => number,
): { items: T[]; nextCursor: string | undefined } {
	const items = rows.slice(0, limit);
	const last = items.at(-1);
	return {
		items,
		nextCursor:
			rows.length > limit && last !== undefined
				? encodeCursor({ key: sortKey(last), id: last.id }, conditions)
				: undefined,
	};
}

export function checkPageSize(limit: number): void {
	if (!Number.isInteger(limit) || limit < 1) {
		throw new RangeError("limit must be a positive integer");
	}
}
