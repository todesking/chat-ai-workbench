import { describe, expect, it } from "vitest";
import { APP_NAME, documentTitle } from "./document-title.ts";

describe("documentTitle", () => {
	it("puts the page title before the app name", () => {
		expect(documentTitle("Providers")).toBe("Providers - Chat AI Workbench");
	});

	it("is the app name alone without a page title", () => {
		expect(documentTitle()).toBe(APP_NAME);
		expect(documentTitle("")).toBe(APP_NAME);
	});
});
