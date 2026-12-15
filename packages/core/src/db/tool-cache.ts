import { and, eq } from "drizzle-orm";
import type { JsonValue } from "../shared/json-value.ts";
import type { Db } from "./database.ts";
import { toolCache } from "./schema.ts";

export function getToolCache(
	db: Db,
	tool: string,
	key: string,
): JsonValue | undefined {
	const row = db
		.select({ value: toolCache.value })
		.from(toolCache)
		.where(and(eq(toolCache.tool, tool), eq(toolCache.key, key)))
		.get();
	return row === undefined ? undefined : row.value;
}

export function putToolCache(
	db: Db,
	tool: string,
	key: string,
	value: JsonValue,
	now: number,
): void {
	db.insert(toolCache)
		.values({ tool, key, value, updatedAt: now })
		.onConflictDoUpdate({
			target: [toolCache.tool, toolCache.key],
			set: { value, updatedAt: now },
		})
		.run();
}
