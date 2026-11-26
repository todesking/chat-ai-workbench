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

	it("leaves out tool calls and results", () => {
		expect(
			messageText([
				{ type: "text", text: "Fetching." },
				{
					type: "tool-call",
					toolCallId: "c1",
					toolName: "web_fetch",
					input: { url: "https://example.com" },
				},
				{
					type: "tool-result",
					toolCallId: "c1",
					toolName: "web_fetch",
					isError: false,
					output: { title: "Example" },
					body: { blobHash: "a".repeat(64), mediaType: "text/markdown" },
				},
				{ type: "text", text: "Summary" },
			]),
		).toBe("Fetching.\n\nSummary");
	});

	it("returns an empty string without text parts", () => {
		expect(messageText([])).toBe("");
	});
});
