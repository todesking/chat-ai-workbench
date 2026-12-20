import { describe, expect, it } from "vitest";
import {
	countLabel,
	messageCopyText,
	messageText,
	quotePreview,
} from "./message-text.ts";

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

describe("quotePreview", () => {
	it("puts the quote on one line", () => {
		expect(quotePreview("  a\n\n  b\tc \n")).toBe("a b c");
	});
});

describe("countLabel", () => {
	it("uses the plural except for one", () => {
		expect(countLabel(1, "aside")).toBe("1 aside");
		expect(countLabel(2, "aside")).toBe("2 asides");
		expect(countLabel(0, "question")).toBe("0 questions");
	});
});

describe("messageCopyText", () => {
	it("replaces citation markers with links to the message's sources", () => {
		expect(
			messageCopyText([
				{ type: "text", text: "Fast. \ue200cite\ue202s1\ue202L2\ue201" },
				{
					type: "source",
					sourceId: "s1",
					url: "https://example.com/",
					title: "Example",
				},
			]),
		).toBe("Fast. ([example.com](https://example.com/))");
	});
});
