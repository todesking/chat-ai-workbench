import type { ContentPart, ToolCallPart, ToolResultPart } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { LlmConfigError } from "./errors.ts";
import { sentParts, toModelMessages } from "./messages.ts";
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
		output: { type: "text", value: JSON.stringify({ id }) },
	};
}

function assistant(...content: LlmMessage["content"]): LlmMessage {
	return { role: "assistant", content };
}

describe("sentParts", () => {
	const everyType: ContentPart[] = [
		{ type: "text", text: "Hi" },
		{ type: "reasoning", text: "Think" },
		{ type: "file", blobHash: "a", mediaType: "image/png" },
		call("a"),
		result("a"),
		{
			type: "source",
			sourceId: "1",
			url: "https://a.example",
			title: "A",
		},
		{ type: "compaction", providerMetadata: { openai: { itemId: "cmp_1" } } },
	];

	function sentTypes(role: LlmMessage["role"]) {
		const sent = sentParts(role, everyType);
		expect(sent).toHaveLength(everyType.length);
		return everyType.filter((_, i) => sent[i]).map((part) => part.type);
	}

	it("selects the text and the files of a user message", () => {
		expect(sentTypes("user")).toEqual(["text", "file"]);
	});

	it("selects everything but the sources of an assistant message", () => {
		expect(sentTypes("assistant")).toEqual([
			"text",
			"reasoning",
			"file",
			"tool-call",
			"tool-result",
			"compaction",
		]);
	});

	it.each<[string, (ContentPart | undefined)[], boolean[]]>([
		["a call without a result", [call("a")], [false]],
		["a result without a call", [result("a")], [false]],
		["a result before its call", [result("a"), call("a")], [false, false]],
		[
			"a second result of a call",
			[call("a"), result("a"), result("a")],
			[true, true, false],
		],
		[
			"only the calls without a result among several",
			[call("a"), call("b"), result("b"), result("c")],
			[false, true, true, false],
		],
		[
			"parts not found, keeping the positions of the others",
			[undefined, call("a"), undefined, result("a"), call("b"), undefined],
			[false, true, false, true, false, false],
		],
	])("leaves out %s", (_, content, expected) => {
		expect(sentParts("assistant", content)).toEqual(expected);
	});

	it("leaves out parts not found of a user message", () => {
		expect(
			sentParts("user", [undefined, { type: "text", text: "Hi" }]),
		).toEqual([false, true]);
	});
});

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

	it("keeps the results of calls the provider ran in the assistant message", async () => {
		const hostedCall = (id: string): ToolCallPart => ({
			...call(id),
			toolName: "web_search",
			providerExecuted: true,
		});
		const hostedResult = (id: string): ToolResultPart => ({
			...result(id),
			toolName: "web_search",
			providerExecuted: true,
		});
		const sentCall = (id: string) => ({
			...modelCall(id),
			toolName: "web_search",
			providerExecuted: true,
		});
		const sentResult = (id: string) => ({
			...modelResult(id),
			toolName: "web_search",
			output: { type: "json", value: { id } },
		});
		expect(
			await toModelMessages([
				user,
				assistant(
					hostedCall("ws_1"),
					hostedResult("ws_1"),
					call("call_1"),
					result("call_1"),
					hostedCall("ws_2"),
					hostedResult("ws_2"),
					{ type: "text", text: "Done" },
					// Interrupted.
					hostedCall("ws_3"),
				),
			]),
		).toEqual([
			{ role: "user", content: [{ type: "text", text: "Hi" }] },
			{
				role: "assistant",
				content: [sentCall("ws_1"), sentResult("ws_1"), modelCall("call_1")],
			},
			{ role: "tool", content: [modelResult("call_1")] },
			{
				role: "assistant",
				content: [
					sentCall("ws_2"),
					sentResult("ws_2"),
					{ type: "text", text: "Done" },
				],
			},
		]);
	});

	it("sends a compaction where it is, next to a call it came after", async () => {
		const providerMetadata = {
			openai: { itemId: "cmp_1", encryptedContent: "enc" },
		};
		expect(
			await toModelMessages([
				{
					role: "assistant",
					content: [
						{ type: "tool-call", toolCallId: "a", toolName: "f", input: {} },
						{ type: "compaction", providerMetadata },
						{
							type: "tool-result",
							toolCallId: "a",
							toolName: "f",
							isError: false,
							output: 1,
						},
						{ type: "compaction", providerMetadata },
					],
				},
				// Never sent in a user message.
				{ role: "user", content: [{ type: "compaction", providerMetadata }] },
			]),
		).toEqual([
			{
				role: "assistant",
				content: [
					{ type: "tool-call", toolCallId: "a", toolName: "f", input: {} },
					{
						type: "custom",
						kind: "openai.compaction",
						providerOptions: providerMetadata,
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "a",
						toolName: "f",
						output: { type: "text", value: "1" },
					},
				],
			},
			{
				role: "assistant",
				content: [
					{
						type: "custom",
						kind: "openai.compaction",
						providerOptions: providerMetadata,
					},
				],
			},
			{ role: "user", content: [] },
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
						type: "text",
						value: '{"title":"Example","truncated":false}\n\n# 本文',
					},
				},
			],
		});
		expect(loaded).toEqual([bodyHash]);
	});

	it("sends the citation markers of a result but not its sources", async () => {
		const marker = "\ue200cite\ue202turn0url0\ue201";
		const messages = await toModelMessages(
			[
				user,
				assistant(
					call("a"),
					result("a", {
						output: { citationMarker: marker },
						body: { blobHash: "b".repeat(64), mediaType: "text/markdown" },
						sources: [
							{
								sourceId: "turn0url0",
								url: "https://example.com/",
								title: "Secret title",
							},
						],
					}),
				),
			],
			{
				loadBlob: () =>
					new TextEncoder().encode(`Citation Marker: ${marker}\n\nText`),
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
						type: "text",
						value: `{"citationMarker":"${marker}"}\n\nCitation Marker: ${marker}\n\nText`,
					},
				},
			],
		});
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

	it("drops sources and sends the citation markers as written", async () => {
		const text = "Rust is fast. \ue200cite\ue202turn0search0\ue201";
		const source = {
			type: "source" as const,
			sourceId: "turn0search0",
			url: "https://example.com",
		};
		const messages = await toModelMessages([
			{ role: "user", content: [{ type: "text", text: "Hi" }, source] },
			assistant({ type: "text", text }, source),
			assistant(source),
		]);
		expect(messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "Hi" }] },
			{ role: "assistant", content: [{ type: "text", text }] },
		]);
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

	it("sends attached images and PDFs as file parts and text files as text", async () => {
		const files: Record<string, Uint8Array> = {
			image: new Uint8Array([1, 2, 3]),
			pdf: new Uint8Array([4, 5, 6]),
			text: new TextEncoder().encode("# Notes\nBody"),
			json: new TextEncoder().encode('{"a":1}'),
		};
		const loaded: string[] = [];
		const messages = await toModelMessages(
			[
				{
					role: "user",
					content: [
						{
							type: "file",
							blobHash: "image",
							mediaType: "image/png",
							filename: "a.png",
						},
						{ type: "file", blobHash: "pdf", mediaType: "application/pdf" },
						{
							type: "file",
							blobHash: "text",
							mediaType: "text/markdown; charset=utf-8",
							filename: 'say "hi" & <go>.md',
						},
						{ type: "file", blobHash: "json", mediaType: "application/json" },
						{ type: "text", text: "Read these" },
					],
				},
			],
			{
				loadFile: async (part) => {
					loaded.push(part.blobHash);
					const data = files[part.blobHash];
					if (data === undefined) throw new Error("missing");
					return data;
				},
			},
		);
		expect(messages).toEqual([
			{
				role: "user",
				content: [
					{
						type: "file",
						data: files.image,
						mediaType: "image/png",
						filename: "a.png",
					},
					{ type: "file", data: files.pdf, mediaType: "application/pdf" },
					{
						type: "text",
						text: '<attachment filename="say &quot;hi&quot; &amp; &lt;go>.md" media-type="text/markdown">\n# Notes\nBody\n</attachment>',
					},
					{
						type: "text",
						text: '<attachment media-type="application/json">\n{"a":1}\n</attachment>',
					},
					{ type: "text", text: "Read these" },
				],
			},
		]);
		expect(loaded.sort()).toEqual(["image", "json", "pdf", "text"]);
	});

	it("requires a file loader for attached text", async () => {
		await expect(
			toModelMessages([
				{
					role: "user",
					content: [{ type: "file", blobHash: "a", mediaType: "text/plain" }],
				},
			]),
		).rejects.toBeInstanceOf(LlmConfigError);
	});
});
