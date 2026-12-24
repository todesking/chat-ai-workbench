import { describe, expect, it } from "vitest";
import { providerLabel } from "./providers.ts";

describe("providerLabel", () => {
	it("names a provider by its display name, else by its ID", () => {
		expect(providerLabel("work", { name: "Work", type: "openai" })).toBe(
			"Work",
		);
		expect(providerLabel("work", { type: "openai" })).toBe("work");
	});
});
