import { describe, expect, it } from "vitest";
import type { ToolCallPart, ToolResultPart } from "../shared/content.ts";
import { LlmConfigError } from "./errors.ts";
import { toModelMessages } from "./messages.ts";
import type { LlmMessage } from "./types.ts";

const user: LlmMessage = {
	role: "user",
	content: [{ type: "text", text: "Hi" }],
};

function call(id: string, input: ToolCallPart["input"] = {}): ToolCallPart {
	return { type: "tool-call", toolCallId: id, toolName: "web_fetch", input };
}

function result(
	id: string,
	extra: Partial<ToolResultPart> = {},
): ToolResultPart {
	return {
		type: "tool-result",
		toolCallId: id,
		toolName: "web_fetch",
		isError: false,
		output: { id },
		...extra,
	};
}

function modelCall(id: string, input: unknown = {}) {
	return { type: "tool-call", toolCallId: id, toolName: "web_fetch", input };
}

function modelResult(id: string) {
	return {
		type: "tool-result",
		toolCallId: id,
		toolName: "web_fetch",
		output: {
			type: "content",
			value: [{ type: "text", text: JSON.stringify({ id }) }],
		},
	};
}

function assistant(...content: LlmMessage["content"]): LlmMessage {
	return { role: "assistant", content };
}

describe("toModelMessages", () => {
	it("splits an assistant message at tool results across steps", async () => {
		const messages = await toModelMessages([
			user,
			assistant(
				{
					type: "reasoning",
					text: "Think",
					providerMetadata: { anthropic: { signature: "sig" } },
				},
				{ type: "text", text: "First" },
				{
					...call("a", { url: "https://a.example" }),
					providerMetadata: { openai: { itemId: "fc_a" } },
				},
				result("a"),
				{ type: "text", text: "Second" },
				call("b"),
				result("b"),
				{ type: "text", text: "Answer" },
			),
		]);
		expect(messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "Hi" }] },
			{
				role: "assistant",
				content: [
					{
						type: "reasoning",
						text: "Think",
						providerOptions: { anthropic: { signature: "sig" } },
					},
					{ type: "text", text: "First" },
					{
						...modelCall("a", { url: "https://a.example" }),
						providerOptions: { openai: { itemId: "fc_a" } },
					},
				],
			},
			{ role: "tool", content: [modelResult("a")] },
			{
				role: "assistant",
				content: [{ type: "text", text: "Second" }, modelCall("b")],
			},
			{ role: "tool", content: [modelResult("b")] },
			{ role: "assistant", content: [{ type: "text", text: "Answer" }] },
		]);
	});

	it("groups several calls of one step and their results", async () => {
		const messages = await toModelMessages([
			user,
			assistant(call("a"), call("b"), result("a"), result("b")),
		]);
		expect(messages.slice(1)).toEqual([
			{ role: "assistant", content: [modelCall("a"), modelCall("b")] },
			{ role: "tool", content: [modelResult("a"), modelResult("b")] },
		]);
	});

	it("sends calls made by the application like the model's", async () => {
		const messages = await toModelMessages([
			user,
			assistant({ ...call("a"), origin: "app" }, result("a")),
		]);
		expect(messages.slice(1)).toEqual([
			{ role: "assistant", content: [modelCall("a")] },
			{ role: "tool", content: [modelResult("a")] },
		]);
	});

	it("drops calls without a result and results without a call", async () => {
		const messages = await toModelMessages([
			user,
			assistant(
				{ type: "text", text: "Fetching" },
				result("orphan"),
				call("a"),
				call("b"),
				result("a"),
				{ type: "text", text: "More" },
				call("interrupted"),
			),
		]);
		expect(messages.slice(1)).toEqual([
			{
				role: "assistant",
				content: [{ type: "text", text: "Fetching" }, modelCall("a")],
			},
			{ role: "tool", content: [modelResult("a")] },
			{ role: "assistant", content: [{ type: "text", text: "More" }] },
		]);
	});

	it("drops a result that comes before its call", async () => {
		const messages = await toModelMessages([
			user,
			assistant(result("a"), call("a"), { type: "text", text: "Hi" }),
		]);
		expect(messages.slice(1)).toEqual([
			{ role: "assistant", content: [{ type: "text", text: "Hi" }] },
		]);
	});

	it("leaves out messages that end up empty", async () => {
		const messages = await toModelMessages([
			user,
			assistant(call("interrupted")),
			assistant(),
			{ role: "user", content: [{ type: "text", text: "Again" }] },
		]);
		expect(messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "Hi" }] },
			{ role: "user", content: [{ type: "text", text: "Again" }] },
		]);
	});

	it("sends the body text after the output and never the raw blob", async () => {
		const bodyHash = "b".repeat(64);
		const rawHash = "c".repeat(64);
		const loaded: string[] = [];
		const messages = await toModelMessages(
			[
				user,
				assistant(
					call("a"),
					result("a", {
						output: { title: "Example", truncated: false },
						body: { blobHash: bodyHash, mediaType: "text/markdown" },
						raw: { blobHash: rawHash, mediaType: "text/html" },
					}),
				),
			],
			{
				loadBlob: (hash) => {
					loaded.push(hash);
					return new TextEncoder().encode("# 本文");
				},
			},
		);
		expect(messages[2]).toEqual({
			role: "tool",
			content: [
				{
					type: "tool-result",
					toolCallId: "a",
					toolName: "web_fetch",
					output: {
						type: "content",
						value: [
							{ type: "text", text: '{"title":"Example","truncated":false}' },
							{ type: "text", text: "# 本文" },
						],
					},
				},
			],
		});
		expect(loaded).toEqual([bodyHash]);
	});

	it("sends error results as error text", async () => {
		const messages = await toModelMessages([
			user,
			assistant(
				call("a", '{"url":'),
				result("a", { isError: true, output: { error: "Invalid input" } }),
			),
		]);
		expect(messages.slice(1)).toEqual([
			// Unparsable input kept as text is sent as an empty input.
			{ role: "assistant", content: [modelCall("a", {})] },
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "a",
						toolName: "web_fetch",
						output: { type: "error-text", value: '{"error":"Invalid input"}' },
					},
				],
			},
		]);
	});

	it("requires a blob loader for results with a body", async () => {
		await expect(
			toModelMessages([
				user,
				assistant(
					call("a"),
					result("a", {
						body: { blobHash: "b".repeat(64), mediaType: "text/plain" },
					}),
				),
			]),
		).rejects.toBeInstanceOf(LlmConfigError);
	});

	it("drops tool parts from user messages", async () => {
		const messages = await toModelMessages([
			{
				role: "user",
				content: [{ type: "text", text: "Hi" }, call("a"), result("a")],
			},
		]);
		expect(messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "Hi" }] },
		]);
	});
});
