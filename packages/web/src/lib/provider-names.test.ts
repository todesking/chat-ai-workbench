import { describe, expect, it } from "vitest";
import { providerDisplayName, providerLabel } from "./provider-names.ts";

const providers = [
	{ id: "work", name: "Work" },
	{ id: "plain", name: null },
];

describe("providerDisplayName", () => {
	it("takes the display name of the current configuration", () => {
		expect(providerDisplayName("work", providers)).toBe("Work");
		expect(providerDisplayName("work", providers, { name: "Older" })).toBe(
			"Work",
		);
	});

	it("shows the ID of a configured provider without a display name", () => {
		expect(providerDisplayName("plain", providers, { name: "Older" })).toBe(
			"plain",
		);
	});

	it("takes the snapshot's name once the provider is gone", () => {
		expect(providerDisplayName("gone", providers, { name: "Gone" })).toBe(
			"Gone",
		);
	});

	it("falls back to the ID", () => {
		expect(providerDisplayName("gone", providers, {})).toBe("gone");
		expect(providerDisplayName("gone", providers)).toBe("gone");
		expect(providerDisplayName("work", undefined)).toBe("work");
	});
});

describe("providerLabel", () => {
	it("is the display name when no other provider shares it", () => {
		expect(providerLabel("work", providers)).toBe("Work");
		expect(providerLabel("plain", providers)).toBe("plain");
	});

	it("adds the ID when another provider is shown with the same name", () => {
		const shared = [
			{ id: "a", name: "OpenAI" },
			{ id: "b", name: "OpenAI" },
			{ id: "c", name: "c" },
			{ id: "d", name: "c" },
		];
		expect(providerLabel("a", shared)).toBe("OpenAI (a)");
		expect(providerLabel("b", shared)).toBe("OpenAI (b)");
		// "c" is shown by its ID already.
		expect(providerLabel("c", shared)).toBe("c");
		expect(providerLabel("d", shared)).toBe("c (d)");
		expect(providerLabel("gone", shared, { name: "OpenAI" })).toBe(
			"OpenAI (gone)",
		);
	});
});
