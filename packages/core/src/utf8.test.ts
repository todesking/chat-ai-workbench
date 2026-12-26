import { describe, expect, it } from "vitest";
import { decodeUtf8 } from "./utf8.ts";

const encoder = new TextEncoder();

describe("decodeUtf8", () => {
	it("drops a leading BOM", () => {
		expect(decodeUtf8(encoder.encode("\uFEFFhé"))).toEqual({
			body: encoder.encode("hé"),
			text: "hé",
		});
	});

	it("keeps text without a BOM", () => {
		expect(decodeUtf8(encoder.encode("hé"))).toEqual({
			body: encoder.encode("hé"),
			text: "hé",
		});
	});

	it("gives undefined for invalid UTF-8", () => {
		expect(decodeUtf8(new Uint8Array([0x61, 0xff]))).toBeUndefined();
	});

	it("accepts empty input", () => {
		expect(decodeUtf8(new Uint8Array())).toEqual({
			body: new Uint8Array(),
			text: "",
		});
	});
});
