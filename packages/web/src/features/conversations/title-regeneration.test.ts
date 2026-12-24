import { describe, expect, it } from "vitest";
import { titleRegenerationError } from "./title-regeneration.ts";

describe("titleRegenerationError", () => {
	it("reports failures only", () => {
		expect(
			titleRegenerationError({
				type: "error",
				error: { code: "rate_limited", message: "Too many requests" },
				content: null,
				seq: 3,
			}),
		).toBe("Failed to regenerate the title: Too many requests");
		expect(
			titleRegenerationError({ type: "aborted", content: null, seq: 2 }),
		).toBeNull();
		expect(
			titleRegenerationError({
				type: "finished",
				finishReason: "stop",
				usage: null,
				content: null,
				seq: 4,
			}),
		).toBeNull();
	});
});
