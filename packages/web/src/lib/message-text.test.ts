import { describe, expect, it } from "vitest";
import { messageText } from "./message-text.ts";

describe("messageText", () => {
	it("joins the text parts and skips reasoning and files", () => {
		expect(
			messageText([
				{ type: "reasoning", text: "thinking" },
				{ type: "text", text: "# Title\n\n**bold**" },
				{ type: "file", mediaType: "image/png", blobHash: "0".repeat(64) },
				{ type: "text", text: "- item" },
			]),
		).toBe("# Title\n\n**bold**\n\n- item");
	});

	it("returns an empty string without text parts", () => {
		expect(messageText([])).toBe("");
	});
});
