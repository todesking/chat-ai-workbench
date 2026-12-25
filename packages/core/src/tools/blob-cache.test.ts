import type { JsonValue } from "@caw/shared";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { CachedBlobSchema, readCachedBlob } from "./blob-cache.ts";
import { testToolContext } from "./test-helpers.ts";
import { type ToolContext, toolContextFor } from "./types.ts";

const FETCHED_AT = "2026-01-02T03:00:00.000Z";
const MAX_AGE = 60;
const bytes = new TextEncoder().encode("body");

const Schema = CachedBlobSchema.extend({ status: z.number() });

// A context `ageMs` after the value was fetched.
function contextAt(ageMs: number): ToolContext {
	const now = new Date(Date.parse(FETCHED_AT) + ageMs);
	return toolContextFor(testToolContext({ now: () => now }), "tool");
}

async function read(
	ctx: ToolContext,
	override: Record<string, JsonValue> = {},
) {
	const rawBlobHash = await ctx.saveBlob(bytes, "text/plain");
	const value = { rawBlobHash, fetchedAt: FETCHED_AT, status: 200 };
	ctx.cache.set("key", { ...value, ...override });
	return { value, result: readCachedBlob(ctx, "key", Schema, MAX_AGE) };
}

describe("readCachedBlob", () => {
	it("returns the value and its bytes until maxAge seconds have passed", async () => {
		const { value, result } = await read(contextAt(MAX_AGE * 1000 - 1));
		expect(result).toEqual({ value, bytes });
	});

	it("returns undefined from exactly maxAge seconds on", async () => {
		expect((await read(contextAt(MAX_AGE * 1000))).result).toBeUndefined();
		expect((await read(contextAt(MAX_AGE * 1000 + 1))).result).toBeUndefined();
	});

	it("returns undefined for a key without a value", () => {
		expect(
			readCachedBlob(contextAt(0), "key", Schema, MAX_AGE),
		).toBeUndefined();
	});

	it("returns undefined when the blob is gone", async () => {
		const { result } = await read(contextAt(0), { rawBlobHash: "gone" });
		expect(result).toBeUndefined();
	});

	it.each<[string, Record<string, JsonValue>]>([
		["a field of another type", { status: "200" }],
		["a hash of another type", { rawBlobHash: null }],
		["a time that is not a date", { fetchedAt: "yesterday" }],
	])("returns undefined for a value with %s", async (_, override) => {
		const { result } = await read(contextAt(0), override);
		expect(result).toBeUndefined();
	});
});
