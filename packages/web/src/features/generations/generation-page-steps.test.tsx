import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelContext, ModelContextMessage } from "../../api/types.ts";
import { llmCall, toolRun } from "../../test-fixtures.ts";
import {
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";
import { RUNNING_REFETCH_MS } from "./generation-details.ts";
import {
	chooseStep,
	context,
	contextMessage,
	contextPaths,
	fetchCall,
	fetchResult,
	firstQuestion,
	openInput,
	openSteps,
	overview,
	question,
	rawPaths,
	routes,
	snapshot,
	textPart,
	toolCalls,
	toolContext,
	toolRuns,
	toolSnapshot,
} from "./generation-test-utils.ts";

// The title generation's request, the server's `TITLE_REQUEST`.
const TITLE_REQUEST = "Write a title for the conversation above.";

function headings(list: HTMLElement) {
	return within(list)
		.getAllByRole("listitem")
		.filter((item) => item.parentElement === list)
		.map(
			(item) =>
				within(item).queryAllByRole("heading")[0]?.textContent ??
				within(item).getAllByRole("button")[0]?.textContent,
		);
}

describe("generation page", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("shows the LLM call's context when Steps is opened", async () => {
		const api = mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		const contextRequested = () =>
			api.requests.some(
				(r) => r.path === "/api/generations/g1/calls/0/context",
			);
		expect(contextRequested()).toBe(false);

		const list = await openInput();
		expect(contextRequested()).toBe(true);
		const items = within(list).getAllByRole("listitem");
		expect(
			items.map((item) => within(item).getAllByRole("heading")[0]?.textContent),
		).toEqual(["System", "User", "Assistant", "User"]);
		expect(
			within(items[0] as HTMLElement).getByRole("heading", { level: 4 }),
		).toHaveTextContent("Settings");
		expect(items[0]).toHaveTextContent("Be brief");
		// Plain text, not Markdown.
		expect(items[2]).toHaveTextContent("First **answer**");
		expect(items[1]?.textContent).toContain("First question\nwith two lines");
		expect(screen.queryByText(/no longer exist/)).toBeNull();
	});

	it("shows the project's name, instructions and documents with their sources", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => ({
					...context,
					system: [
						{ source: "settings", text: "Be brief" },
						{
							source: "project_name",
							text: "<project_name>\nResearch\n</project_name>",
						},
						{
							source: "project_instructions",
							text: "<project_instructions>\nUse metric units\n</project_instructions>",
						},
						{
							source: "project_documents",
							text: "<project_documents>\n- d1: notes.md (text/markdown, 12 chars)\n</project_documents>",
						},
						{
							source: "citations",
							text: "<citations>\nCopy the markers\n</citations>",
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const system = within(list).getAllByRole("listitem")[0];
		if (!system) throw new Error("missing system");
		const sections = within(system).getAllByRole("heading", { level: 4 });
		expect(sections.map((heading) => heading.textContent)).toEqual([
			"Settings",
			"Project name",
			"Project instructions",
			"Project documents",
			"Citations",
		]);
		expect(system).toHaveTextContent(
			/Project name.*Research.*Project instructions.*Use metric units.*Project documents.*d1: notes\.md \(text\/markdown, 12 chars\)/,
		);
	});

	it("shows the tools given to the model with their schemas collapsed", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => ({
					...context,
					tools: [
						{
							name: "web_fetch",
							description: "Fetch a web page",
							inputSchema: {
								type: "object",
								properties: { url: { type: "string" } },
							},
						},
					],
					toolChoice: "auto",
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const tools = within(list)
			.getAllByRole("listitem")
			.find((item) => within(item).queryByRole("heading", { name: "Tools" }));
		if (!tools) throw new Error("missing tools");
		expect(tools).toHaveTextContent("web_fetch");
		expect(tools).toHaveTextContent("Fetch a web page");
		expect(
			within(tools).queryByRole("region", {
				name: "Input schema of web_fetch",
			}),
		).toBeNull();
		await userEvent.click(
			within(tools).getByRole("button", { name: /Input schema of web_fetch/ }),
		);
		expect(
			within(tools).getByRole("region", { name: "Input schema of web_fetch" }),
		).toHaveTextContent('"url"');
	});

	it("shows the options of a tool the provider runs instead of its schema", async () => {
		const inputSchema = { type: "object", properties: {} };
		const given: ModelContext["tools"] = [
			{ name: "web_fetch", description: "Fetch a web page", inputSchema },
			{
				name: "web_search",
				description: "Search the web",
				inputSchema,
				hosted: { options: { country: "JP" } },
			},
			{
				name: "other_search",
				description: "Search",
				inputSchema,
				hosted: { options: {} },
			},
		];
		const estimate = (tokens: number) => ({ tokens, cachedTokens: 0 });
		mockApi(
			routes(
				() => snapshot(),
				() => ({ ...context, tools: given, toolChoice: "auto" }),
				() => ({
					input: {
						scaled: true,
						unattributed: 0,
						system: [estimate(3)],
						tools: [estimate(77), estimate(0), estimate(0)],
						messages: context.messages.map(({ parts }) => ({
							parts: parts.map(() => estimate(5)),
						})),
					},
					output: null,
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const tools = within(list)
			.getAllByRole("listitem")
			.find((item) => within(item).queryByRole("heading", { name: "Tools" }));
		if (!tools) throw new Error("missing tools");
		expect(
			within(tools).getByRole("region", { name: "Options of web_search" }),
		).toHaveTextContent('{ "country": "JP" }');
		expect(
			within(tools).getByText(/^Run by the provider with these options/),
		).toBeInTheDocument();
		expect(
			within(tools).getByText(/^Run by the provider, without options/),
		).toBeInTheDocument();
		expect(
			within(tools)
				.getAllByRole("button")
				.map((button) => button.textContent),
		).toEqual(["Input schema of web_fetch"]);
		// The size of the hosted tools is not known: not "0 tokens".
		expect(await within(tools).findAllByText("77 tokens")).toHaveLength(2);
		expect(within(tools).queryByText("0 tokens")).toBeNull();
	});

	it("leaves the tools out when there are none", async () => {
		mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		expect(within(list).queryByRole("heading", { name: "Tools" })).toBeNull();
	});

	it("shows reasoning and tool calls of input messages", async () => {
		const reply: ModelContextMessage = {
			role: "assistant",
			messageId: "a1",
			parts: [
				{ type: "reasoning" as const, text: "Need the page" },
				{
					type: "tool-call" as const,
					toolCallId: "t1",
					toolName: "web_fetch",
					input: { url: "https://example.com/a" },
				},
				{
					type: "tool-result" as const,
					toolCallId: "t1",
					toolName: "web_fetch",
					isError: true,
					output: { error: "http_error", message: "HTTP 404" },
				},
				{ type: "text" as const, text: "Could not fetch it" },
			].map((part, index) => ({ ref: { message: "a1", part: index }, part })),
		};
		mockApi(
			routes(
				() => snapshot(),
				() => ({ system: [], tools: [], messages: [firstQuestion, reply] }),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const items = within(list).getAllByRole("listitem");
		expect(items).toHaveLength(2);
		const assistant = items[1];
		if (!assistant) throw new Error("missing message");
		expect(assistant).toHaveTextContent("Reasoning");
		expect(assistant).toHaveTextContent("Need the page");
		expect(assistant).toHaveTextContent("Could not fetch it");
		expect(assistant).not.toHaveTextContent("Not sent");
		const call = within(assistant).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("https://example.com/a");
		expect(call).toHaveTextContent("Error");
		await userEvent.click(call);
		expect(
			within(
				within(assistant).getByRole("region", { name: "Output" }),
			).getByRole("row", { name: "message HTTP 404" }),
		).toBeInTheDocument();
	});

	it("marks the parts a title generation did not send and its title request", async () => {
		const reply: ModelContextMessage = {
			role: "assistant",
			messageId: "a1",
			parts: [
				{
					ref: { message: "a1", part: 0 },
					treatment: { type: "omitted" },
					part: { type: "reasoning", text: "Thinking it over" },
				},
				{
					ref: { message: "a1", part: 1 },
					treatment: { type: "omitted" },
					part: {
						type: "tool-call",
						toolCallId: "t1",
						toolName: "web_fetch",
						input: { url: "https://example.com/a" },
					},
				},
				{
					ref: { message: "a1", part: 2 },
					treatment: { type: "omitted" },
					part: {
						type: "tool-result",
						toolCallId: "t1",
						toolName: "web_fetch",
						isError: false,
						output: { title: "A" },
					},
				},
				textPart("a1", 3, "The answer"),
			],
		};
		mockApi(
			routes(
				() => snapshot({ purpose: "title", messageId: null }),
				() => ({
					system: [],
					tools: [],
					messages: [
						firstQuestion,
						reply,
						{
							role: "user",
							messageId: null,
							parts: [
								{
									ref: { inline: { type: "text", text: TITLE_REQUEST } },
									part: { type: "text", text: TITLE_REQUEST },
								},
							],
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const items = within(list).getAllByRole("listitem");
		expect(
			items.map((item) => within(item).getAllByRole("heading")[0]?.textContent),
		).toEqual(["User", "Assistant", "User"]);
		const [, assistant, request] = items;
		if (!assistant || !request) throw new Error("missing messages");
		const omitted = within(assistant).getByRole("button", {
			name: "Not sent: reasoning, tool call, tool result",
		});
		expect(assistant).not.toHaveTextContent("Thinking it over");
		expect(assistant).toHaveTextContent("The answer");
		await userEvent.click(omitted);
		expect(assistant).toHaveTextContent("Thinking it over");
		expect(
			within(assistant).getByRole("button", { name: /web_fetch/ }),
		).toHaveTextContent("https://example.com/a");
		expect(
			within(request).getByRole("region", { name: "Added by the app" }),
		).toHaveTextContent(TITLE_REQUEST);
		expect(screen.queryByText(/instruction asking for a title/)).toBeNull();
	});

	it("shows the text sent in place of an elided part", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => ({
					system: [],
					tools: [],
					messages: [
						{
							role: "assistant",
							messageId: "a1",
							parts: [
								{
									ref: { message: "a1", part: 0 },
									part: {
										type: "tool-call",
										toolCallId: "t1",
										toolName: "web_fetch",
										input: { url: "https://example.com/a" },
									},
								},
								{
									ref: { message: "a1", part: 1 },
									treatment: {
										type: "elided",
										placeholder: "(result left out)",
									},
									part: {
										type: "tool-result",
										toolCallId: "t1",
										toolName: "web_fetch",
										isError: false,
										output: { title: "The long page" },
									},
								},
							],
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		const elided = within(list).getByRole("region", { name: "Elided" });
		expect(elided).toHaveTextContent("(result left out)");
		expect(elided).not.toHaveTextContent("The long page");
		// The call shows the result as sent.
		await userEvent.click(
			within(list).getByRole("button", { name: /web_fetch/ }),
		);
		expect(
			within(list).getByRole("region", { name: "Output" }),
		).toHaveTextContent("(result left out)");
	});

	it("tells how many input parts no longer exist", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => ({
					...context,
					messages: [
						firstQuestion,
						{
							role: "assistant",
							messageId: "a1",
							parts: [
								{ ref: { message: "a1", part: 0 }, part: null },
								{ ref: { message: "a1", part: 1 }, part: null },
							],
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const list = await openInput();
		expect(
			screen.getByText("2 input parts no longer exist."),
		).toBeInTheDocument();
		expect(within(list).getAllByRole("listitem")[2]).toHaveTextContent(
			"(2 parts not found)",
		);
	});

	it("tells that a generation ended before calling the LLM without fetching", async () => {
		const api = mockApi(
			routes(() =>
				snapshot({
					status: "error",
					llmCalls: [],
					error: { code: "settings_invalid", message: "Bad settings" },
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText("The generation ended before calling the LLM."),
		).toBeInTheDocument();
		expect(screen.queryByRole("tab", { name: "Step" })).toBeNull();
		expect(screen.queryByRole("tab", { name: "Raw data" })).toBeNull();
		expect(contextPaths(api)).toEqual([]);
		expect(rawPaths(api)).toEqual([]);
	});

	it("shows a failure to load the context", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() =>
					new Reply(500, {
						error: { code: "internal_error", message: "Broken" },
					}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText(/Could not load the input: Broken/),
		).toBeInTheDocument();
	});

	it("shows the step's output parts in order", async () => {
		mockApi(
			routes(() =>
				snapshot({
					llmCalls: [llmCall({ outputEnd: 4 })],
					output: [
						{ type: "reasoning", text: "Think about\nthe question" },
						{ type: "text", text: "Second **answer**\nwith two lines" },
						{
							type: "file",
							blobHash: "a".repeat(64),
							mediaType: "image/png",
							filename: "chart.png",
						},
						{
							type: "source",
							sourceId: "turn0search0",
							url: "https://example.com/a",
							title: "Article",
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		const list = await screen.findByRole("list", { name: "Output" });
		const items = within(list).getAllByRole("listitem");
		expect(items).toHaveLength(4);
		const [reasoning, text, file, source] = items;
		if (!reasoning || !text || !file || !source) {
			throw new Error("missing parts");
		}
		expect(within(reasoning).getByRole("heading").textContent).toBe(
			"Reasoning",
		);
		expect(reasoning.textContent).toContain("Think about\nthe question");
		// Plain text, not Markdown.
		expect(within(text).queryByRole("heading")).toBeNull();
		expect(text.textContent).toContain("Second **answer**\nwith two lines");
		expect(file).toHaveTextContent("File");
		expect(file).toHaveTextContent("chart.png (image/png)");
		expect(source).toHaveTextContent(
			"Sourceturn0search0 Article · https://example.com/a",
		);
	});

	it("shows a tool call with its result as one output item", async () => {
		mockApi(
			routes(() =>
				snapshot({
					llmCalls: [llmCall({ outputEnd: 3 })],
					output: [
						{
							type: "tool-call",
							toolCallId: "t1",
							toolName: "web_fetch",
							input: { url: "https://example.com/a" },
						},
						{
							type: "tool-result",
							toolCallId: "t1",
							toolName: "web_fetch",
							isError: true,
							output: { error: "http_error", message: "HTTP 404" },
						},
						{ type: "text", text: "Could not fetch it" },
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		const list = await screen.findByRole("list", { name: "Output" });
		const items = within(list).getAllByRole("listitem");
		expect(items).toHaveLength(2);
		const call = within(list).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("https://example.com/a");
		expect(call).toHaveTextContent("Error");
		await userEvent.click(call);
		expect(
			within(within(list).getByRole("region", { name: "Output" })).getByRole(
				"row",
				{ name: "message HTTP 404" },
			),
		).toBeInTheDocument();
	});

	it("tells that the output of a running generation comes when it finishes", async () => {
		mockApi(
			routes(() =>
				snapshot({ status: "running", finishedAt: null, output: null }),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText(/The generation is running/),
		).toBeInTheDocument();
		expect(screen.queryByText(/No output was recorded/)).toBeNull();
		expect(screen.queryByRole("list", { name: "Output" })).toBeNull();
		expect(
			screen.getByRole("button", { name: "Open Raw data" }),
		).toBeInTheDocument();
	});

	it("points to the step's Raw data when no output was recorded", async () => {
		const api = mockApi(
			routes(() =>
				snapshot({
					output: null,
					llmCalls: [
						llmCall({ finishReason: "tool-calls" }),
						llmCall({ call: 1, outputStart: 1, outputEnd: 2 }),
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(
			await screen.findByText(/No output was recorded for this generation/),
		).toHaveTextContent("Raw data");
		expect(screen.queryByRole("list", { name: "Output" })).toBeNull();
		expect(rawPaths(api)).toEqual([]);

		await userEvent.click(
			screen.getByRole("button", { name: "Open Raw data" }),
		);
		expect(screen.getByRole("tab", { name: "Raw data" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		expect(
			await screen.findByRole("heading", { name: "Request body" }),
		).toBeInTheDocument();
		// The raw data of the step shown, the last one.
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/1/raw"]);
	});
});

describe("generation steps", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("has the Overview, Diff and Steps tabs and shows the last step first", async () => {
		const api = mockApi(routes(() => toolSnapshot(), toolContext));
		await renderApp("/generations/g1");
		await overview();
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"Overview",
			"Diff",
			"Steps",
		]);
		await openSteps();
		expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
			"Step 3 · stop",
		);
		expect(screen.getByRole("tab", { name: "Step" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const output = await screen.findByRole("list", { name: "Output" });
		expect(within(output).getAllByRole("listitem")).toHaveLength(1);
		expect(output).toHaveTextContent("The final answer");
		await screen.findByRole("list", { name: "Input" });
		// With the previous call's context to compare with.
		expect(contextPaths(api).sort()).toEqual([
			"/api/generations/g1/calls/1/context",
			"/api/generations/g1/calls/2/context",
		]);
		expect(rawPaths(api)).toEqual([]);
		await userEvent.click(screen.getByRole("combobox", { name: "Step" }));
		expect(
			(await screen.findAllByRole("option")).map(
				(option) => option.textContent,
			),
		).toEqual(["Step 1 · tool-calls", "Step 2 · tool-calls", "Step 3 · stop"]);
	});

	it("switches to the context and output of the step chosen", async () => {
		const api = mockApi(routes(() => toolSnapshot(), toolContext));
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		await chooseStep("Step 1 · tool-calls");
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
				"Step 1 · tool-calls",
			),
		);
		const input = await screen.findByRole("list", { name: "Input" });
		// Nothing to compare with: everything is shown.
		expect(headings(input)).toEqual(["System", "Tools", "User"]);
		expect(input).toHaveTextContent("Look these up");
		expect(input).not.toHaveTextContent(/Same as/);
		expect(contextPaths(api)).toContain("/api/generations/g1/calls/0/context");
		const output = screen.getByRole("list", { name: "Output" });
		const call = within(output).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("https://example.com/a");
		expect(output).not.toHaveTextContent("https://example.com/b");
		expect(output).not.toHaveTextContent("The final answer");
	});

	it("folds what an LLM call's input shares with the previous call's", async () => {
		mockApi(routes(() => toolSnapshot(), toolContext));
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		await chooseStep("Step 2 · tool-calls");
		await waitFor(() =>
			expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
				"Step 2 · tool-calls",
			),
		);
		const input = await screen.findByRole("list", { name: "Input" });
		expect(headings(input)).toEqual([
			"System: same as step 1",
			"Tools: same as step 1",
			"Same as step 1 (1 message)",
			"Assistant",
		]);
		expect(input).not.toHaveTextContent("Look these up");
		expect(input).not.toHaveTextContent("Fetch a web page");
		// The previous step's output parts are open.
		const output = within(input).getAllByRole("listitem").at(-1);
		if (!output) throw new Error("missing output");
		expect(
			within(output).getByRole("button", { name: /web_fetch/ }),
		).toHaveTextContent("https://example.com/a");

		await userEvent.click(
			within(input).getByRole("button", { name: "Same as step 1 (1 message)" }),
		);
		const folded = within(input).getByRole("list", {
			name: "Same as step 1 (1 message)",
		});
		expect(headings(folded)).toEqual(["User"]);
		expect(folded).toHaveTextContent("Look these up");
		await userEvent.click(
			within(input).getByRole("button", { name: "Tools: same as step 1" }),
		);
		expect(input).toHaveTextContent("Fetch a web page");
	});

	it("splits a message whose first parts are the same as the previous call's", async () => {
		mockApi(routes(() => toolSnapshot(), toolContext));
		await renderApp("/generations/g1");
		await overview();
		const input = await openInput();
		await waitFor(() =>
			expect(headings(input)).toEqual([
				"System: same as step 2",
				"Tools: same as step 2",
				"Same as step 2 (1 message, 2 parts)",
				"Assistant (continued)",
			]),
		);
		const added = within(input).getAllByRole("listitem").at(-1);
		if (!added) throw new Error("missing parts");
		expect(
			within(added).getByRole("button", { name: /web_fetch/ }),
		).toHaveTextContent("https://example.com/b");
		expect(added).not.toHaveTextContent("https://example.com/a");

		await userEvent.click(
			within(input).getByRole("button", {
				name: "Same as step 2 (1 message, 2 parts)",
			}),
		);
		const folded = within(input).getByRole("list", {
			name: "Same as step 2 (1 message, 2 parts)",
		});
		expect(headings(folded)).toEqual(["User", "Assistant"]);
		expect(
			within(folded).getByRole("button", { name: /web_fetch/ }),
		).toHaveTextContent("https://example.com/a");
	});

	it("keeps the input shown while the previous call's context that failed to load is fetched again", async () => {
		const held = deferred();
		let refetching = false;
		mockApi(
			routes(
				() => toolSnapshot({ llmCalls: toolCalls.slice(0, 2) }),
				(call) => {
					if (call === 0) {
						return refetching
							? held.promise.then(() => toolContext(0))
							: new Reply(400, {
									error: { code: "bad_request", message: "Broken" },
								});
					}
					// Tells when the refetch is shown.
					return refetching
						? {
								...toolContext(call),
								messages: [
									...toolContext(call).messages,
									contextMessage("user", "u2", "Refetched"),
								],
							}
						: toolContext(call);
				},
			),
		);
		await renderApp("/generations/g1");
		await overview();
		const input = await openInput();
		expect(headings(input)).toEqual(["System", "Tools", "User", "Assistant"]);
		const call = within(input).getByRole("button", { name: /Page A/ });
		await userEvent.click(call);
		expect(call).toHaveAttribute("aria-expanded", "true");

		refetching = true;
		appEvents().onEvent({
			type: "generation",
			id: "g1",
			conversationId: "c1",
		});
		await screen.findByText("Refetched");
		expect(input).toBeInTheDocument();
		expect(call).toBeInTheDocument();
		expect(call).toHaveAttribute("aria-expanded", "true");

		held.resolve();
		await waitFor(() =>
			expect(headings(input)).toEqual([
				"System: same as step 1",
				"Tools: same as step 1",
				"Same as step 1 (1 message)",
				"Assistant",
				"User",
			]),
		);
		expect(input).toBeInTheDocument();
	});

	it("shows the URL prefetch as a step without input or raw data", async () => {
		const api = mockApi(
			routes(
				() =>
					snapshot({
						output: [
							{ ...fetchCall("app_1", "https://example.com/a"), origin: "app" },
							fetchResult("app_1", "Page A"),
							{ type: "text", text: "Summary" },
						],
						llmCalls: [
							llmCall({
								startedAt: 1600,
								finishReason: "stop",
								outputStart: 2,
								outputEnd: 3,
							}),
						],
						toolRuns: [
							toolRun({
								call: null,
								toolCallId: "app_1",
								callPart: 0,
								resultPart: 1,
								finishedAt: 1500,
								isError: false,
							}),
						],
					}),
				() => ({
					...context,
					messages: [
						question,
						{
							role: "assistant",
							messageId: null,
							parts: [
								{
									ref: { output: 0 },
									part: fetchCall("app_1", "https://example.com/a"),
								},
								{ ref: { output: 1 }, part: fetchResult("app_1", "Page A") },
							],
						},
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		await overview();
		await openSteps();
		expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
			"Step 2 · stop",
		);
		// The first LLM call is compared with nothing.
		const input = await screen.findByRole("list", { name: "Input" });
		expect(input).not.toHaveTextContent(/Same as/);
		expect(contextPaths(api)).toEqual(["/api/generations/g1/calls/0/context"]);

		await chooseStep("Step 1 · URL prefetch");
		expect(
			await screen.findByText(/No input: the app fetched the URLs/),
		).toBeInTheDocument();
		expect(screen.queryByRole("list", { name: "Input" })).toBeNull();
		const output = screen.getByRole("list", { name: "Output" });
		const call = within(output).getByRole("button", { name: /web_fetch/ });
		expect(call).toHaveTextContent("https://example.com/a");
		expect(call).toHaveTextContent("Auto-fetched");
		await userEvent.click(call);
		expect(
			within(within(output).getByRole("region", { name: "Output" })).getByRole(
				"row",
				{ name: "title Page A" },
			),
		).toBeInTheDocument();
		expect(output).not.toHaveTextContent("Summary");

		await userEvent.click(screen.getByRole("tab", { name: "Raw data" }));
		expect(
			await screen.findByText(/The URL prefetch made no LLM call/),
		).toBeInTheDocument();
		expect(rawPaths(api)).toEqual([]);
	});

	it("shows no step picker for a single step", async () => {
		mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		expect(screen.queryByRole("combobox", { name: "Step" })).toBeNull();
		expect(
			await screen.findByRole("list", { name: "Output" }),
		).toHaveTextContent("Second **answer**");
	});

	it("opens the step of a row of the Overview's step table", async () => {
		mockApi(routes(() => toolSnapshot(), toolContext));
		await renderApp("/generations/g1");
		const panel = await overview();
		const rows = within(panel.getByRole("table", { name: "Steps" }))
			.getAllByRole("row")
			.slice(1);
		expect(rows).toHaveLength(3);
		const finishReason = rows[0]?.querySelectorAll("td")[3];
		if (!finishReason) throw new Error("missing cell");
		await userEvent.click(finishReason);
		expect(screen.getByRole("tab", { name: "Steps" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
			"Step 1 · tool-calls",
		);
		expect(
			await screen.findByRole("list", { name: "Output" }),
		).toHaveTextContent("https://example.com/a");

		// From the keyboard, through the row's button, and on the step itself
		// even when Raw data was shown.
		await userEvent.click(screen.getByRole("tab", { name: "Raw data" }));
		await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
		const button = (await overview()).getByRole("button", {
			name: "Open step 2",
		});
		button.focus();
		await userEvent.keyboard("{Enter}");
		expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
			"Step 2 · tool-calls",
		);
		expect(screen.getByRole("tab", { name: "Step" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	it("follows the last step of a running generation until another is chosen", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const running = (calls: number) =>
			toolSnapshot({
				status: "running",
				usage: null,
				finishReason: null,
				finishedAt: null,
				output: null,
				llmCalls: [
					...toolCalls.slice(0, calls - 1),
					llmCall({
						call: calls - 1,
						startedAt: 1000 + calls * 400,
						finishedAt: null,
						finishReason: null,
						outputStart: (calls - 1) * 2,
						outputEnd: null,
					}),
				],
				toolRuns: toolRuns.slice(0, calls - 1),
			});
		let current = running(1);
		mockApi(routes(() => current, toolContext));
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await renderApp("/generations/g1");
		await overview();
		await openSteps(user);
		await screen.findByRole("list", { name: "Input" });
		expect(screen.queryByRole("combobox", { name: "Step" })).toBeNull();

		current = running(2);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		const picker = () => screen.getByRole("combobox", { name: "Step" });
		await waitFor(() => expect(picker()).toHaveTextContent("Step 2 · running"));

		await chooseStep("Step 1 · tool-calls", user);
		await waitFor(() =>
			expect(picker()).toHaveTextContent("Step 1 · tool-calls"),
		);
		current = running(3);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await user.click(picker());
		await waitFor(() =>
			expect(
				screen.getAllByRole("option").map((option) => option.textContent),
			).toEqual([
				"Step 1 · tool-calls",
				"Step 2 · tool-calls",
				"Step 3 · running",
			]),
		);
		await user.keyboard("{Escape}");
		// The chosen step stays.
		expect(picker()).toHaveTextContent("Step 1 · tool-calls");
	});
});
