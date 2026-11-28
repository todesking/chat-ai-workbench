import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openMemoryDatabase } from "./database.ts";
import { toolCache } from "./schema.ts";
import { getToolCache, putToolCache } from "./tool-cache.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

describe("tool cache", () => {
	it("reads back what was written and returns undefined for unknown keys", () => {
		expect(getToolCache(db, "web_fetch", "a")).toBeUndefined();
		putToolCache(db, "web_fetch", "a", { n: 1, list: ["x", null] }, 10);
		expect(getToolCache(db, "web_fetch", "a")).toEqual({
			n: 1,
			list: ["x", null],
		});
	});

	it("replaces the value when the same key is written again", () => {
		putToolCache(db, "web_fetch", "a", { n: 1 }, 10);
		putToolCache(db, "web_fetch", "a", { n: 2 }, 20);
		expect(getToolCache(db, "web_fetch", "a")).toEqual({ n: 2 });
		expect(db.select().from(toolCache).all()).toEqual([
			{ tool: "web_fetch", key: "a", value: { n: 2 }, updatedAt: 20 },
		]);
	});

	it("keeps separate rows for the same key of different tools", () => {
		putToolCache(db, "web_fetch", "a", "fetch", 10);
		putToolCache(db, "search", "a", "search", 10);
		expect(getToolCache(db, "web_fetch", "a")).toBe("fetch");
		expect(getToolCache(db, "search", "a")).toBe("search");
		expect(db.select().from(toolCache).all()).toHaveLength(2);
	});

	it("keeps a JSON null apart from a missing key", () => {
		putToolCache(db, "web_fetch", "a", null, 10);
		expect(getToolCache(db, "web_fetch", "a")).toBeNull();
	});
});
