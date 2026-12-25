import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ContentPart,
	LlmCallTokens,
	ModelContext,
	TokenEstimate,
} from "../../api/types.ts";
import { llmCall, toolRun } from "../../test-fixtures.ts";
import { deferred, mockApi, Reply, renderApp } from "../../test-utils.tsx";
import { RUNNING_REFETCH_MS } from "./generation-details.ts";
import {
	context,
	contextMessage,
	fetchCall,
	fetchResult,
	openInput,
	openSteps,
	overview,
	routes,
	snapshot,
	toolContext,
	toolSnapshot,
} from "./generation-test-utils.ts";

const t = (tokens: number, cachedTokens = 0): TokenEstimate => ({
	tokens,
	cachedTokens,
});

function callTokens(
	input: Partial<LlmCallTokens["input"]>,
	output: LlmCallTokens["output"] = null,
): LlmCallTokens {
	return {
		input: {
			scaled: true,
			unattributed: 0,
			system: [],
			tools: [],
			messages: [],
			...input,
		},
		output,
	};
}

// The tokens shown beside a heading (or a line standing for one).
function tokensBeside(element: HTMLElement | undefined) {
	return element?.nextElementSibling?.textContent;
}

function tokenPaths(api: ReturnType<typeof mockApi>) {
	return api.requests.map((r) => r.path).filter((p) => p.endsWith("/tokens"));
}

describe("token counts", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const part = (messageId: string, index: number, content: ContentPart) => ({
		ref: { message: messageId, part: index },
		part: content,
	});

	const tokenContext: ModelContext = {
		system: [
			{ source: "settings", text: "Be brief" },
			{ source: "project_instructions", text: "Use metric units" },
		],
		tools: [
			{
				name: "web_fetch",
				description: "Fetch a web page",
				inputSchema: { type: "object" },
			},
		],
		toolChoice: "auto",
		messages: [
			contextMessage("user", "u1", "First question"),
			{
				role: "assistant",
				messageId: "a1",
				parts: [
					part("a1", 0, { type: "reasoning", text: "Need the page" }),
					part("a1", 1, fetchCall("t1", "https://example.com/a")),
					part("a1", 2, fetchResult("t1", "Page A")),
					part("a1", 3, { type: "text", text: "Here it is" }),
					{
						...part("a1", 4, { type: "text", text: "Hidden" }),
						treatment: { type: "omitted" },
					},
					{ ref: { message: "a1", part: 5 }, part: null },
				],
			},
			{
				role: "user",
				messageId: "u2",
				parts: [
					part("u2", 0, {
						type: "file",
						blobHash: "a".repeat(64),
						mediaType: "image/png",
						filename: "chart.png",
					}),
					part("u2", 1, { type: "text", text: "And this?" }),
					{
						...part("u2", 2, { type: "text", text: "A long paste" }),
						treatment: { type: "elided", placeholder: "(paste left out)" },
					},
				],
			},
		],
	};

	const tokenEstimates = callTokens({
		tools: [t(50, 50)],
		system: [t(10, 10), t(20, 15)],
		messages: [
			{ parts: [t(100)] },
			{ parts: [t(7), t(11), t(13), t(17), null, null] },
			{ parts: [null, t(5), t(3)] },
		],
	});

	it("shows the estimated tokens of the input's elements", async () => {
		const api = mockApi(
			routes(
				() =>
					snapshot({
						llmCalls: [
							llmCall({
								usage: {
									inputTokens: 1200,
									cachedInputTokens: 75,
									outputTokens: 20,
								},
							}),
						],
					}),
				() => tokenContext,
				() => tokenEstimates,
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		expect(
			await screen.findByText("1,200 tokens · 75 cached"),
		).toBeInTheDocument();
		expect(tokenPaths(api)).toEqual(["/api/generations/g1/calls/0/tokens"]);
		const [system, tools, user, assistant, second] = within(list)
			.getAllByRole("listitem")
			.filter((item) => item.parentElement === list);
		if (!system || !tools || !user || !assistant || !second) {
			throw new Error("missing items");
		}

		expect(
			tokensBeside(within(system).getByRole("heading", { name: "System" })),
		).toBe("30 tokens · 25 cached");
		expect(
			within(system)
				.getAllByRole("heading", { level: 4 })
				.map((heading) => tokensBeside(heading)),
		).toEqual(["10 tokens · cached", "20 tokens · 15 cached"]);

		expect(
			tokensBeside(within(tools).getByRole("heading", { name: "Tools" })),
		).toBe("50 tokens · cached");
		// The only tool does not repeat the total.
		expect(tools).toHaveTextContent("web_fetch");
		expect(within(tools).getAllByText(/tokens/)).toHaveLength(1);

		expect(
			tokensBeside(within(user).getByRole("heading", { name: "User" })),
		).toBe("100 tokens");
		// The only part does not repeat it.
		expect(within(user).getAllByText("100 tokens")).toHaveLength(1);

		// The parts shown, not those left out or not found.
		expect(
			tokensBeside(
				within(assistant).getByRole("heading", { name: "Assistant" }),
			),
		).toBe("48 tokens");
		expect(
			tokensBeside(
				within(assistant).getByRole("heading", { name: "Reasoning" }),
			),
		).toBe("7 tokens");
		expect(within(assistant).getByText("17 tokens")).toBeInTheDocument();
		const call = within(assistant).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("24 tokens");
		await userEvent.click(call);
		expect(
			tokensBeside(within(assistant).getByRole("heading", { name: "Input" })),
		).toBe("11 tokens");
		expect(
			tokensBeside(within(assistant).getByRole("heading", { name: "Output" })),
		).toBe("13 tokens");
		await userEvent.click(
			within(assistant).getByRole("button", { name: /Not sent/ }),
		);
		expect(assistant).toHaveTextContent("Hidden");
		expect(assistant).toHaveTextContent("(part not found)");
		expect(
			within(assistant)
				.queryAllByText(/^\d+ tokens?$/)
				.map((count) => count.textContent),
		).toEqual([
			"48 tokens",
			"7 tokens",
			"24 tokens",
			"11 tokens",
			"13 tokens",
			"17 tokens",
		]);

		expect(
			tokensBeside(within(second).getByRole("heading", { name: "User" })),
		).toBe("8 tokens");
		// No count for an image, the text sent in place of an elided part's.
		expect(
			within(second).getByRole("heading", { name: "File" }).parentElement,
		).not.toHaveTextContent(/tokens/);
		expect(
			tokensBeside(
				within(
					within(second).getByRole("region", { name: "Elided" }),
				).getByText("Elided"),
			),
		).toBe("3 tokens");
	});

	it("leaves the count of an only item to the heading above it", async () => {
		mockApi(
			routes(
				() => snapshot({ llmCalls: [llmCall()] }),
				() => ({
					system: [{ source: "settings", text: "Be brief" }],
					tools: ["web_fetch", "kagi_search"].map((name) => ({
						name,
						description: name,
						inputSchema: { type: "object" },
					})),
					toolChoice: "auto",
					messages: [
						{
							role: "user",
							messageId: "u1",
							parts: [
								{
									...part("u1", 0, { type: "text", text: "A long paste" }),
									treatment: { type: "elided", placeholder: "(left out)" },
								},
							],
						},
						{
							role: "assistant",
							messageId: "a1",
							parts: [
								{
									...part("a1", 0, { type: "reasoning", text: "Hidden" }),
									treatment: { type: "omitted" },
								},
								part("a1", 1, fetchCall("t1", "https://example.com/a")),
								part("a1", 2, fetchResult("t1", "Page A")),
							],
						},
						{
							role: "user",
							messageId: "u2",
							parts: [
								part("u2", 0, { type: "text", text: "One" }),
								part("u2", 1, { type: "text", text: "Two" }),
							],
						},
					],
				}),
				() =>
					callTokens({
						system: [t(10)],
						tools: [t(20), t(30)],
						messages: [
							{ parts: [t(3)] },
							{ parts: [null, t(11), t(13)] },
							{ parts: [t(4), t(5)] },
						],
					}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		await within(list).findByText("10 tokens");
		const counts = () =>
			within(list)
				.getAllByRole("listitem")
				.filter((item) => item.parentElement === list)
				.map((item) =>
					within(item)
						.getAllByText(/^\d+ tokens$/)
						.map((count) => count.textContent),
				);
		expect(counts()).toEqual([
			["10 tokens"],
			["50 tokens", "20 tokens", "30 tokens"],
			["3 tokens"],
			["24 tokens"],
			["9 tokens", "4 tokens", "5 tokens"],
		]);
		// The call and its result still have their own.
		await userEvent.click(
			within(list).getByRole("button", { name: /web_fetch.*example/ }),
		);
		expect(counts()[3]).toEqual(["24 tokens", "11 tokens", "13 tokens"]);
	});

	it("tells that the counts are not scaled to the provider's and what is not broken down", async () => {
		mockApi(
			routes(
				() =>
					snapshot({
						llmCalls: [llmCall({ usage: { inputTokens: 500 } })],
					}),
				() => tokenContext,
				() =>
					callTokens({
						...tokenEstimates.input,
						scaled: false,
						unattributed: 300,
					}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		expect(
			await screen.findByText(
				"500 tokens · estimated with a generic tokenizer · 300 tokens not broken down (files, hosted tools or compacted history)",
			),
		).toBeInTheDocument();
	});

	it("leaves the compacted parts and the compaction out of the totals", async () => {
		const compaction: ContentPart = {
			type: "compaction",
			providerMetadata: { openai: { itemId: "cmp_1" } },
		};
		const compacted = (index: number, content: ContentPart) => ({
			...part("a1", index, content),
			treatment: { type: "compacted" as const },
		});
		mockApi(
			routes(
				() =>
					snapshot({
						output: [compaction, { type: "text", text: "New answer" }],
						llmCalls: [llmCall({ outputEnd: 2 })],
					}),
				() => ({
					system: [],
					tools: [],
					messages: [
						{
							...contextMessage("user", "u1", "Old question"),
							parts: [
								{
									...part("u1", 0, { type: "text", text: "Old question" }),
									treatment: { type: "compacted" },
								},
							],
						},
						{
							role: "assistant",
							messageId: "a1",
							parts: [
								{
									...part("a1", 0, { type: "reasoning", text: "Old thought" }),
									treatment: { type: "omitted" },
								},
								compacted(1, { type: "text", text: "Old answer" }),
								part("a1", 2, compaction),
								part("a1", 3, { type: "text", text: "Kept answer" }),
							],
						},
					],
				}),
				() =>
					callTokens(
						{
							scaled: false,
							unattributed: 60,
							messages: [
								{ parts: [null] },
								{ parts: [null, null, null, t(7)] },
							],
						},
						{ scaled: false, unattributed: 9, start: 0, parts: [null, 4] },
					),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const input = await openInput();
		const [question, reply] = within(input).getAllByRole("listitem");
		if (!question || !reply) throw new Error("missing messages");
		await within(reply).findAllByText("7 tokens");
		expect(tokensBeside(within(reply).getByText("Assistant"))).toBe("7 tokens");
		expect(within(question).queryByText(/tokens/)).toBeNull();

		expect(question).not.toHaveTextContent("Old question");
		await userEvent.click(
			within(question).getByRole("button", {
				name: "Not sent (compacted): text",
			}),
		);
		expect(question).toHaveTextContent("Old question");
		expect(
			within(reply)
				.getAllByRole("button")
				.map((button) => button.textContent),
		).toEqual(["Not sent: reasoning", "Not sent (compacted): text"]);
		expect(reply).toHaveTextContent("Kept answer");

		// The compaction, given and written, has no count of its own.
		const output = screen.getByRole("list", { name: "Output" });
		for (const place of [reply, output]) {
			const item = within(place).getByRole("heading", {
				name: "Compacted history",
			}).parentElement?.parentElement;
			expect(item).toHaveTextContent(/^Compacted history.*encrypted/);
			expect(item).not.toHaveTextContent(/tokens/);
		}
		expect(output).toHaveTextContent("4 tokens");
	});

	it("adds the estimates up without a reported count", async () => {
		mockApi(
			routes(
				() => snapshot({ llmCalls: [llmCall()] }),
				() => tokenContext,
				() =>
					callTokens(
						{ ...tokenEstimates.input, scaled: false, unattributed: null },
						{ scaled: false, unattributed: null, start: 0, parts: [4] },
					),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		expect(
			await screen.findByText(
				"236 tokens · estimated with a generic tokenizer",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText("4 tokens · estimated with a generic tokenizer"),
		).toBeInTheDocument();
	});

	it("shows the estimated tokens of the output's parts", async () => {
		mockApi(
			routes(
				() =>
					snapshot({
						output: [
							{ type: "reasoning", text: "Think" },
							{ type: "text", text: "Fetching" },
							fetchCall("t1", "https://example.com/a"),
							fetchResult("t1", "Page A"),
						],
						llmCalls: [
							llmCall({
								finishReason: "tool-calls",
								outputEnd: 3,
								usage: { outputTokens: 50, reasoningTokens: 20 },
							}),
						],
						toolRuns: [
							toolRun({ toolCallId: "t1", callPart: 2, resultPart: 3 }),
						],
					}),
				() => context,
				() =>
					callTokens(
						{},
						{ scaled: true, unattributed: 0, start: 0, parts: [20, 25, 5] },
					),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText("50 tokens · 20 reasoning"),
		).toBeInTheDocument();
		const list = screen.getByRole("list", { name: "Output" });
		const [reasoning, text, tool] = within(list).getAllByRole("listitem");
		if (!reasoning || !text || !tool) throw new Error("missing parts");
		expect(
			tokensBeside(
				within(reasoning).getByRole("heading", { name: "Reasoning" }),
			),
		).toBe("20 tokens");
		expect(text).toHaveTextContent("25 tokens");
		const call = within(tool).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("5 tokens");
		await userEvent.click(call);
		expect(
			tokensBeside(within(tool).getByRole("heading", { name: "Input" })),
		).toBe("5 tokens");
		// Tool results are not counted.
		expect(
			within(tool).getByRole("heading", { name: "Output" }).parentElement,
		).not.toHaveTextContent(/tokens/);
	});

	it("tells the reasoning tokens reported without reasoning text", async () => {
		mockApi(
			routes(
				() =>
					snapshot({
						llmCalls: [
							llmCall({ usage: { outputTokens: 30, reasoningTokens: 10 } }),
						],
					}),
				() => context,
				() =>
					callTokens(
						{},
						{ scaled: true, unattributed: 10, start: 0, parts: [20] },
					),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText(
				"30 tokens · 10 reasoning · 10 reasoning tokens without reasoning text",
			),
		).toBeInTheDocument();
		// The only part's count is not the heading's.
		expect(screen.getByRole("list", { name: "Output" })).toHaveTextContent(
			"20 tokens",
		);
	});

	it("adds up what is folded under the previous step's", async () => {
		mockApi(
			routes(
				() => toolSnapshot(),
				toolContext,
				(call) =>
					callTokens({
						tools: [t(50, 50)],
						system: [t(10, 10)],
						messages:
							call === 0
								? [{ parts: [t(30)] }]
								: [
										{ parts: [t(30, 20)] },
										{
											parts: Array.from({ length: call * 2 }, (_, index) =>
												t(index + 1),
											),
										},
									],
					}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const input = await openInput();
		const folded = (name: string) =>
			tokensBeside(within(input).getByRole("button", { name }));
		await waitFor(() =>
			expect(folded("Same as step 2 (1 message, 2 parts)")).toBe(
				"33 tokens · 20 cached",
			),
		);
		expect(folded("System: same as step 2")).toBe("10 tokens · cached");
		expect(folded("Tools: same as step 2")).toBe("50 tokens · cached");
		// The rest of the split message.
		expect(
			tokensBeside(
				within(input).getByRole("heading", { name: "Assistant (continued)" }),
			),
		).toBe("7 tokens");
	});

	it("keeps the elements and the focus when the counts arrive", async () => {
		const held = deferred();
		mockApi(
			routes(
				() => toolSnapshot(),
				(call) => (call === 2 ? tokenContext : toolContext(call)),
				async () => {
					await held.promise;
					return tokenEstimates;
				},
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const input = await openInput();
		await userEvent.click(
			within(input).getByRole("button", { name: /^web_fetch/ }),
		);
		const fold = within(input).getByRole("button", {
			name: "Tools: same as step 2",
		});
		fold.focus();
		const elements = () => [
			...within(input).getAllByRole("heading"),
			...within(input).getAllByRole("button"),
			within(input).getByText("Elided"),
		];
		const before = elements();
		expect(within(input).queryByText(/tokens/)).toBeNull();

		held.resolve();
		await within(input).findAllByText("50 tokens · cached");
		expect(fold).toHaveFocus();
		const after = elements();
		expect(after).toHaveLength(before.length);
		for (const [index, element] of after.entries()) {
			expect(element).toBe(before[index]);
		}
	});

	it("shows the input and output without counts when they cannot be loaded", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => context,
				() => new Reply(404, { error: { code: "not_found", message: "Gone" } }),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		expect(
			await screen.findByText("Token counts could not be loaded."),
		).toBeInTheDocument();
		expect(list).toHaveTextContent("First question");
		expect(screen.getByRole("list", { name: "Output" })).toHaveTextContent(
			"Second **answer**",
		);
		expect(screen.queryByText(/\d+ tokens?\b/)).toBeNull();
	});

	it("fetches the estimates again once the call ends", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let current = snapshot({
			status: "running",
			usage: null,
			finishReason: null,
			finishedAt: null,
			output: null,
			llmCalls: [
				llmCall({
					finishedAt: null,
					attempts: [{ startedAt: 1000 }],
					finishReason: null,
					outputEnd: null,
				}),
			],
		});
		const api = mockApi(
			routes(
				() => current,
				() => context,
				() =>
					current.status === "running"
						? callTokens({
								scaled: false,
								unattributed: null,
								messages: [
									{ parts: [t(4)] },
									{ parts: [t(5)] },
									{ parts: [t(6)] },
								],
							})
						: callTokens(
								{
									messages: [
										{ parts: [t(2)] },
										{ parts: [t(3)] },
										{ parts: [t(5)] },
									],
								},
								{ scaled: true, unattributed: 0, start: 0, parts: [20] },
							),
			),
		);
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await renderApp("/generations/g1");
		await overview();
		await openSteps(user);
		expect(
			await screen.findByText("15 tokens · estimated with a generic tokenizer"),
		).toBeInTheDocument();
		expect(tokenPaths(api)).toHaveLength(1);

		current = snapshot();
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		// The reported input tokens, with the estimates scaled to them.
		expect(await screen.findByText("10 tokens")).toBeInTheDocument();
		// The output's heading, not repeated by its only part.
		expect(await screen.findAllByText("20 tokens")).toHaveLength(1);
		expect(tokenPaths(api)).toHaveLength(2);
	});
});
