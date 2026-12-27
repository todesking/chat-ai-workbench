import { describe, expect, it } from "vitest";
import { TimestampSchema } from "./schema-helpers.ts";

describe("TimestampSchema", () => {
	it.each([-8.64e15, 0, 8.64e15])("accepts %d", (value) => {
		expect(TimestampSchema.safeParse(value).success).toBe(true);
	});

	it.each([-8.64e15 - 1, 8.64e15 + 1])("refuses %d", (value) => {
		expect(TimestampSchema.safeParse(value).success).toBe(false);
	});
});
