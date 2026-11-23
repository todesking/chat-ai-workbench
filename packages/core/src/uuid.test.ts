import { describe, expect, it } from "vitest";
import { uuidv7 } from "./uuid.ts";

describe("uuidv7", () => {
	it("produces RFC 9562 version 7 UUIDs", () => {
		const id = uuidv7();
		expect(id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(uuidv7()).not.toBe(id);
	});

	it("encodes the timestamp in the first 48 bits", () => {
		const id = uuidv7(0x0190a5c4b2e1);
		expect(id.startsWith("0190a5c4-b2e1-7")).toBe(true);
		expect(uuidv7(1) < uuidv7(2)).toBe(true);
	});
});
