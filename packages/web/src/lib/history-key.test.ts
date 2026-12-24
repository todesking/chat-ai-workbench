import { describe, expect, it } from "vitest";
import { historyKey } from "./history-key.ts";

describe("historyKey", () => {
	it("tells entries of the same URL apart by the router's key", () => {
		const state = { __TSR_index: 0 };
		expect(
			historyKey({ href: "/c/a", state: { ...state, __TSR_key: "k1" } }),
		).toBe("k1");
		expect(historyKey({ href: "/c/a", state })).toBe("/c/a");
	});
});
