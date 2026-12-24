import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ContentPart,
	GenerationRaw,
	GenerationSnapshot,
	LlmCall,
	LlmCallTokens,
	ModelContext,
	ModelContextMessage,
	ModelContextPart,
	TokenEstimate,
	ToolRun,
} from "../lib/api-types.ts";
import { RUNNING_REFETCH_MS } from "../lib/generation-details.ts";
import {
	type ApiRoute,
	deferred,
	mockApi,
	Reply,
	renderApp,
} from "../test-utils.tsx";

function llmCall(overrides: Partial<LlmCall> = {}): LlmCall {
	return {
		call: 0,
		startedAt: 1000,
		finishedAt: 2500,
		attempts: [{ startedAt: 1000, finishedAt: 2500, status: 200 }],
		usage: null,
		finishReason: "stop",
		outputStart: 0,
		outputEnd: 1,
		...overrides,
	};
}

function toolRun(overrides: Partial<ToolRun> = {}): ToolRun {
	return {
		call: 0,
		toolCallId: "t",
		toolName: "web_fetch",
		callPart: 0,
		resultPart: null,
		startedAt: 1000,
		finishedAt: null,
		isError: null,
		...overrides,
	};
}

function raw(
	call: number,
	attempts: GenerationRaw["attempts"] = [],
	requestBody: string | null = null,
): GenerationRaw {
	return { generationId: "g1", call, requestBody, attempts };
}

function snapshot(
	overrides: Partial<GenerationSnapshot> = {},
): GenerationSnapshot {
	return {
		id: "g1",
		conversationId: "c1",
		purpose: "reply",
		presetId: "p1",
		provider: "p",
		model: "model-1",
		settings: {
			provider: "p",
			model: "model-1",
			presetId: "p1",
			system: "Be brief",
			params: { temperature: 0.5 },
		},
		providerSnapshot: { type: "openai", baseURL: "https://api.example.com" },
		inputMessageIds: ["u1", "a1", "u2"],
		status: "complete",
		usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
		finishReason: "stop",
		error: null,
		startedAt: 1000,
		finishedAt: 2500,
		messageId: "a2",
		previousGenerationId: null,
		previousVersionGenerationId: null,
		output: [{ type: "text", text: "Second **answer**" }],
		toolOptions: null,
		projectContext: null,
		llmCalls: [
			llmCall({
				usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
			}),
		],
		toolRuns: [],
		...overrides,
	};
}

function textPart(
	messageId: string,
	part: number,
	text: string,
): ModelContextPart {
	return { ref: { message: messageId, part }, part: { type: "text", text } };
}

function contextMessage(
	role: ModelContextMessage["role"],
	messageId: string,
	text: string,
): ModelContextMessage {
	return { role, messageId, parts: [textPart(messageId, 0, text)] };
}

// The title generation's request, `TITLE_REQUEST` of @caw/core.
const TITLE_REQUEST = "Write a title for the conversation above.";

const firstQuestion = contextMessage(
	"user",
	"u1",
	"First question\nwith two lines",
);

const context: ModelContext = {
	system: [{ source: "settings", text: "Be brief" }],
	tools: [],
	messages: [
		firstQuestion,
		contextMessage("assistant", "a1", "First **answer**"),
		contextMessage("user", "u2", "Second question"),
	],
};

function routes(
	generation: () => GenerationSnapshot | Reply,
	callContext: (call: number) => ModelContext | Reply = () => context,
	// No estimates by default; the steps are shown without token counts.
	callTokens: (
		call: number,
	) => LlmCallTokens | Reply | Promise<LlmCallTokens> = () =>
		new Reply(404, { error: { code: "not_found", message: "Not found" } }),
): ApiRoute[] {
	return [
		["GET", /^\/api\/generations\/([^/]+)$/, () => generation()],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/tokens$/,
			({ params: [n] }) => callTokens(Number(n)),
		],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/context$/,
			({ params: [n] }) => callContext(Number(n)),
		],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/raw$/,
			({ params: [n] }) => raw(Number(n)),
		],
		[
			"GET",
			/^\/api\/presets$/,
			() => [
				{
					id: "p1",
					name: "Preset One",
					settings: {
						provider: "p",
						model: "model-1",
						system: "Be brief",
						params: { temperature: 0.5 },
					},
				},
			],
		],
	];
}

function field(region: HTMLElement, label: string) {
	const term = within(region).getByText(label, { selector: "dt" });
	return term.nextElementSibling?.textContent;
}

function rawPaths(api: ReturnType<typeof mockApi>) {
	return api.requests.map((r) => r.path).filter((p) => p.endsWith("/raw"));
}

async function overview() {
	return within(await screen.findByRole("tabpanel"));
}

async function openSteps(user: Pick<UserEvent, "click"> = userEvent) {
	await user.click(screen.getByRole("tab", { name: "Steps" }));
}

async function openInput() {
	await openSteps();
	return screen.findByRole("list", { name: "Input" });
}

async function openRaw(user: Pick<UserEvent, "click"> = userEvent) {
	await openSteps(user);
	await user.click(await screen.findByRole("tab", { name: "Raw data" }));
}

async function chooseStep(
	label: string,
	user: Pick<UserEvent, "click"> = userEvent,
) {
	await user.click(screen.getByRole("combobox", { name: "Step" }));
	await user.click(await screen.findByRole("option", { name: label }));
}

function contextPaths(api: ReturnType<typeof mockApi>) {
	return api.requests.map((r) => r.path).filter((p) => p.endsWith("/context"));
}

describe("generation page", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("shows the overview of a reply", async () => {
		mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		const panel = await overview();
		expect(
			screen.getByRole("heading", { name: "Generation" }),
		).toBeInTheDocument();
		const fields = panel.getByText("Status", { selector: "dt" }).closest("dl");
		if (!(fields instanceof HTMLElement)) throw new Error("no fields");
		expect(field(fields, "Status")).toBe("complete");
		expect(field(fields, "Purpose")).toBe("reply");
		expect(field(fields, "Provider / model")).toBe("p / model-1");
		expect(field(fields, "Duration")).toBe("1.5 s");
		expect(field(fields, "Finish reason")).toBe("stop");
		await waitFor(() => expect(field(fields, "Preset")).toBe("Preset One"));
		expect(panel.getByRole("link", { name: "Open message" })).toHaveAttribute(
			"href",
			"/c/c1?m=a2",
		);

		const usage = panel.getByRole("region", { name: "Usage" });
		expect(field(usage, "Input tokens")).toBe("10");
		expect(field(usage, "Output tokens")).toBe("20");
		expect(field(usage, "Total tokens")).toBe("30");
		expect(within(usage).queryByText("Reasoning tokens")).toBeNull();
		expect(within(usage).queryByText("Cached input tokens")).toBeNull();

		expect(panel.queryByRole("region", { name: "Error" })).toBeNull();
		expect(
			panel.getByRole("region", { name: "Settings JSON" }).textContent,
		).toBe(JSON.stringify({ params: { temperature: 0.5 } }, null, 2));
		const provider = panel.getByRole("region", { name: "Provider" });
		expect(field(provider, "ID")).toBe("p");
		expect(field(provider, "Type")).toBe("openai");
		expect(field(provider, "Base URL")).toBe("https://api.example.com");

		await userEvent.click(panel.getByRole("button", { name: "Snapshot JSON" }));
		expect(
			JSON.parse(
				panel.getByRole("region", { name: "Snapshot JSON" }).textContent ?? "",
			),
		).toMatchObject({ id: "g1", inputMessageIds: ["u1", "a1", "u2"] });
	});

	it("shows the options the tools ran with", async () => {
		mockApi(
			routes(() =>
				snapshot({
					toolOptions: {
						web_fetch: { maxChars: 500, cacheMaxAge: 3600 },
						search: {},
					},
				}),
			),
		);
		await renderApp("/generations/g1");
		const panel = await overview();
		const tools = panel.getByRole("region", { name: "Tool options" });
		const webFetch = within(tools).getByRole("region", {
			name: "web_fetch options",
		});
		expect(field(webFetch, "maxChars")).toBe("500");
		expect(field(webFetch, "cacheMaxAge")).toBe("3600");
		expect(
			within(
				within(tools).getByRole("region", { name: "search options" }),
			).getByText("No options."),
		).toBeInTheDocument();
	});

	describe("project context", () => {
		const longInstructions = Array.from(
			{ length: 10 },
			(_, i) => `Rule ${i + 1}`,
		).join("\n");
		const context = {
			projectId: "pr1",
			name: "Research",
			instructions: longInstructions,
			documents: [
				{ id: "d1", name: "Memo", mediaType: "text/markdown", chars: 1234 },
				{ id: "d2", name: "paper.pdf", mediaType: "application/pdf", chars: 1 },
			],
			tools: ["search_project_documents", "read_project_document"],
		};
		const projectList = (ids: string[]): ApiRoute => [
			"GET",
			/^\/api\/projects$/,
			() => ({
				items: ids.map((id) => ({
					id,
					name: "Research (renamed)",
					presetId: null,
					instructions: null,
					createdAt: 1,
					updatedAt: 1,
					lastActivityAt: 1,
					deletedAt: null,
					documentCount: 2,
					conversationCount: 0,
				})),
			}),
		];

		it("shows the project, its instructions, documents and tools", async () => {
			mockApi([
				...routes(() => snapshot({ projectContext: context })),
				projectList(["pr1"]),
			]);
			await renderApp("/generations/g1");
			const panel = await overview();
			const project = within(panel.getByRole("region", { name: "Project" }));
			expect(
				await project.findByRole("link", { name: "Research" }),
			).toHaveAttribute("href", "/p/pr1");
			const instructions = project.getByRole("region", {
				name: "Instructions",
			});
			expect(instructions).toHaveTextContent("Rule 6");
			expect(instructions).not.toHaveTextContent("Rule 7");
			await userEvent.click(project.getByRole("button", { name: "Show all" }));
			expect(instructions).toHaveTextContent("Rule 10");
			const documents = project.getByRole("list", {
				name: "Project documents",
			});
			expect(
				within(documents)
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(["Memo Markdown, 1,234 chars", "paper.pdf PDF, 1 char"]);
			expect(
				within(project.getByRole("list", { name: "Document tools" }))
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(["search_project_documents", "read_project_document"]);
		});

		it("names a deleted project without a link", async () => {
			const api = mockApi([
				...routes(() =>
					snapshot({
						projectContext: {
							...context,
							instructions: null,
							documents: [],
							tools: [],
						},
					}),
				),
				projectList(["pr2"]),
			]);
			await renderApp("/generations/g1");
			const panel = await overview();
			const project = within(panel.getByRole("region", { name: "Project" }));
			await waitFor(() =>
				expect(api.requests.map((r) => r.path)).toContain("/api/projects"),
			);
			expect(project.getByText("Research")).toBeInTheDocument();
			expect(project.queryByRole("link")).toBeNull();
			expect(
				project.queryByRole("region", { name: "Instructions" }),
			).toBeNull();
			expect(project.getAllByText("None.")).toHaveLength(3);
		});

		it("is left out for a generation outside any project", async () => {
			mockApi(routes(() => snapshot()));
			await renderApp("/generations/g1");
			const panel = await overview();
			expect(panel.queryByRole("region", { name: "Project" })).toBeNull();
		});
	});

	it("shows no tool options when none were recorded", async () => {
		mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		const panel = await overview();
		expect(panel.getByRole("region", { name: "Usage" })).toBeInTheDocument();
		expect(panel.queryByRole("region", { name: "Tool options" })).toBeNull();
	});

	it.each([
		["the current display name", [{ id: "p", name: "Now" }], "Now"],
		["the snapshot's name of a deleted provider", [], "Then"],
		["the ID when neither has a name", [{ id: "p", name: null }], "p"],
	])("names the provider by %s", async (_, providers, shown) => {
		mockApi([
			...routes(() =>
				snapshot({
					providerSnapshot: {
						type: "openai",
						...(shown === "p" ? {} : { name: "Then" }),
					},
				}),
			),
			[
				"GET",
				/^\/api\/providers$/,
				() => providers.map((p) => ({ ...p, type: "openai" })),
			],
		]);
		await renderApp("/generations/g1");
		const panel = await overview();
		const fields = panel.getByText("Status", { selector: "dt" }).closest("dl");
		if (!(fields instanceof HTMLElement)) throw new Error("no fields");
		await waitFor(() =>
			expect(field(fields, "Provider / model")).toBe(`${shown} / model-1`),
		);
	});

	it("shows the error and the attempts of a failed title generation", async () => {
		mockApi(
			routes(() =>
				snapshot({
					purpose: "title",
					presetId: "gone",
					status: "error",
					usage: null,
					finishReason: null,
					messageId: null,
					error: {
						code: "provider_error",
						message: "Rate limited",
						status: 429,
						details: { retryAfter: 3 },
					},
					llmCalls: [
						llmCall({
							finishedAt: 2400,
							attempts: [
								{
									startedAt: 1000,
									finishedAt: 1200,
									status: 503,
									error: "Service unavailable",
								},
								{ startedAt: 2000, finishedAt: 2400, status: 429 },
							],
							finishReason: null,
						}),
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		const panel = await overview();
		expect(
			panel.getByRole("link", { name: "Open conversation" }),
		).toHaveAttribute("href", "/c/c1");
		const fields = panel.getByText("Status", { selector: "dt" }).closest("dl");
		if (!(fields instanceof HTMLElement)) throw new Error("no fields");
		await waitFor(() => expect(field(fields, "Preset")).toBe("gone"));
		expect(
			within(panel.getByRole("region", { name: "Usage" })).getByText(
				"Not reported.",
			),
		).toBeInTheDocument();

		const error = panel.getByRole("region", { name: "Error" });
		expect(field(error, "Code")).toBe("provider_error");
		expect(field(error, "Message")).toBe("Rate limited");
		expect(field(error, "HTTP status")).toBe("429");
		expect(within(error).queryByText(/retryAfter/)).toBeNull();
		await userEvent.click(
			within(error).getByRole("button", { name: "Error details" }),
		);
		expect(
			within(error).getByRole("region", { name: "Error details" }).textContent,
		).toBe(JSON.stringify({ retryAfter: 3 }, null, 2));

		const rows = within(panel.getByRole("table", { name: "Attempts" }))
			.getAllByRole("row")
			.slice(1)
			.map((row) =>
				within(row)
					.getAllByRole("cell")
					.map((cell) => cell.textContent),
			);
		expect(rows).toHaveLength(2);
		expect(rows[0]?.[0]).toBe("1");
		expect(rows[0]?.slice(2)).toEqual(["200 ms", "503", "Service unavailable"]);
		expect(rows[1]?.[0]).toBe("2");
		expect(rows[1]?.slice(2)).toEqual(["400 ms", "429", "-"]);
	});

	it("leaves out the attempts table of a generation that failed before the first LLM call", async () => {
		mockApi(routes(() => snapshot({ llmCalls: [] })));
		await renderApp("/generations/g1");
		const panel = await overview();
		expect(panel.queryByRole("table")).toBeNull();
		expect(panel.queryByRole("region", { name: "Attempts" })).toBeNull();
	});

	it("shows a table of the steps of a generation with several steps", async () => {
		mockApi(
			routes(() =>
				snapshot({
					finishedAt: 4000,
					llmCalls: [
						llmCall({
							finishedAt: 1500,
							attempts: [{ startedAt: 1000, finishedAt: 1500, status: 200 }],
							usage: { inputTokens: 1200, outputTokens: 30 },
							finishReason: "tool-calls",
							outputEnd: 2,
						}),
						llmCall({
							call: 1,
							startedAt: 2800,
							finishedAt: 4000,
							attempts: [
								{ startedAt: 2800, finishedAt: 2900, status: 503 },
								{ startedAt: 3000, finishedAt: 4000, status: 200 },
							],
							usage: { inputTokens: 3000, outputTokens: 200 },
							outputStart: 4,
							outputEnd: 5,
						}),
					],
					toolRuns: [
						toolRun({
							toolCallId: "t1",
							callPart: 0,
							resultPart: 2,
							startedAt: 1500,
							finishedAt: 2700,
							isError: false,
						}),
						toolRun({
							toolCallId: "t2",
							callPart: 1,
							resultPart: 3,
							startedAt: 1500,
							finishedAt: 1600,
							isError: true,
						}),
					],
				}),
			),
		);
		await renderApp("/generations/g1");
		const panel = await overview();
		const table = panel.getByRole("table", { name: "Steps" });
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual([
			"#",
			"Started",
			"Duration",
			"Finish reason",
			"Tokens (in / out)",
			"Attempts",
			"Tools",
		]);
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows).toHaveLength(2);
		const cells = (row: HTMLElement) =>
			within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent);
		const [first, second] = rows;
		if (!first || !second) throw new Error("missing rows");
		expect(cells(first).slice(0, 6)).toEqual([
			"1",
			"+0 ms",
			// Until the last of its tool runs ended.
			"1.7 s",
			"tool-calls",
			"1,200 / 30",
			"1",
		]);
		const tools = within(
			within(first).getByRole("list", { name: "Tools of step 1" }),
		).getAllByRole("listitem");
		expect(tools.map((tool) => tool.textContent)).toEqual([
			"web_fetch1.2 s",
			"web_fetchError100 ms",
		]);
		expect(cells(second)).toEqual([
			"2",
			"+1.8 s",
			"1.2 s",
			"stop",
			"3,000 / 200",
			"2",
			"-",
		]);

		// The attempts of all LLM calls, numbered through.
		const attempts = within(panel.getByRole("table", { name: "Attempts" }))
			.getAllByRole("row")
			.slice(1);
		expect(
			attempts.map((row) => {
				const [number, , ...rest] = cells(row);
				return [number, ...rest];
			}),
		).toEqual([
			["1", "500 ms", "200", "-"],
			["2", "100 ms", "503", "-"],
			["3", "1.0 s", "200", "-"],
		]);
	});

	it("shows the URL prefetch as the first step of the table", async () => {
		mockApi(
			routes(() =>
				snapshot({
					finishedAt: 3000,
					llmCalls: [
						llmCall({
							startedAt: 1600,
							finishedAt: 3000,
							usage: { inputTokens: 500, outputTokens: 20 },
							outputStart: 4,
							outputEnd: 5,
						}),
					],
					toolRuns: [
						toolRun({
							call: null,
							toolCallId: "app_1",
							callPart: 0,
							resultPart: 2,
							startedAt: 1000,
							finishedAt: 1400,
							isError: false,
						}),
						toolRun({
							call: null,
							toolCallId: "app_2",
							callPart: 1,
							resultPart: 3,
							startedAt: 1000,
							finishedAt: 1500,
							isError: true,
						}),
					],
					error: {
						code: "prefetch_failed",
						message: "Failed to fetch https://b.test/ (http_error)",
						details: {
							failures: [
								{ url: "https://b.test/", code: "http_error", message: "" },
							],
						},
					},
				}),
			),
		);
		await renderApp("/generations/g1");
		const panel = await overview();
		const table = panel.getByRole("table", { name: "Steps" });
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows).toHaveLength(2);
		const cells = (row: HTMLElement) =>
			within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent);
		const [prefetch, call] = rows;
		if (!prefetch || !call) throw new Error("missing rows");
		// No finish reason, tokens nor attempts for the prefetch.
		expect(cells(prefetch).slice(0, 6)).toEqual([
			"1URL prefetch",
			"+0 ms",
			"500 ms",
			"",
			"",
			"",
		]);
		expect(
			within(within(prefetch).getByRole("list", { name: "Tools of step 1" }))
				.getAllByRole("listitem")
				.map((tool) => tool.textContent),
		).toEqual(["web_fetch400 ms", "web_fetchError500 ms"]);
		expect(cells(call)).toEqual([
			"2",
			"+600 ms",
			"1.4 s",
			"stop",
			"500 / 20",
			"1",
			"-",
		]);
		expect(
			within(panel.getByRole("list", { name: "Failed URLs" })).getByText(
				"https://b.test/",
			),
		).toBeInTheDocument();
	});

	it("leaves out the step table for one step", async () => {
		mockApi(
			routes(() =>
				snapshot({
					llmCalls: [llmCall()],
				}),
			),
		);
		await renderApp("/generations/g1");
		const panel = await overview();
		expect(panel.getByRole("table", { name: "Attempts" })).toBeInTheDocument();
		expect(panel.queryByRole("table", { name: "Steps" })).toBeNull();
		expect(panel.queryByRole("region", { name: "Steps" })).toBeNull();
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

	it("shows the project's instructions and documents with their sources", async () => {
		mockApi(
			routes(
				() => snapshot(),
				() => ({
					...context,
					system: [
						{ source: "settings", text: "Be brief" },
						{
							source: "project_instructions",
							text: "<project_instructions>\nUse metric units\n</project_instructions>",
						},
						{
							source: "project_documents",
							text: "<project_documents>\n- d1: notes.md (text/markdown, 12 chars)\n</project_documents>",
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
			"Project instructions",
			"Project documents",
		]);
		expect(system).toHaveTextContent(
			/Project instructions.*Use metric units.*Project documents.*d1: notes\.md \(text\/markdown, 12 chars\)/,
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
			within(assistant).getByRole("region", { name: "Output" }),
		).toHaveTextContent('"message": "HTTP 404"');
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
			await screen.findByText(/Failed to load the input: Broken/),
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
			within(list).getByRole("region", { name: "Output" }),
		).toHaveTextContent('"message": "HTTP 404"');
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

	it("fetches a running generation again until it finishes", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let current = snapshot({
			status: "running",
			usage: null,
			finishReason: null,
			finishedAt: null,
			llmCalls: [
				llmCall({
					finishedAt: null,
					attempts: [{ startedAt: 1000 }],
					finishReason: null,
					outputEnd: null,
				}),
			],
		});
		const api = mockApi(routes(() => current));
		const loads = () =>
			api.requests.filter((r) => r.path === "/api/generations/g1").length;
		await renderApp("/generations/g1");
		const panel = await overview();
		const fields = panel.getByText("Status", { selector: "dt" }).closest("dl");
		if (!(fields instanceof HTMLElement)) throw new Error("no fields");
		expect(field(fields, "Status")).toBe("running");
		expect(field(fields, "Duration")).toBe("running");
		expect(loads()).toBe(1);

		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(loads()).toBe(2));

		current = snapshot();
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(loads()).toBe(3));
		await waitFor(() => expect(field(fields, "Status")).toBe("complete"));
		expect(field(fields, "Duration")).toBe("1.5 s");
		expect(
			within(panel.getByRole("region", { name: "Usage" })).getByText(
				"Total tokens",
			),
		).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS * 3);
		expect(loads()).toBe(3);
	});

	it("adds steps to the table as a running generation is fetched again", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const step = (startedAt: number, finished: boolean): LlmCall =>
			llmCall({
				call: startedAt / 1000 - 1,
				startedAt,
				finishedAt: finished ? startedAt + 500 : null,
				attempts: [{ startedAt }],
				finishReason: finished ? "tool-calls" : null,
				outputEnd: finished ? 1 : null,
			});
		const running = (llmCalls: LlmCall[]) =>
			snapshot({
				status: "running",
				usage: null,
				finishReason: null,
				finishedAt: null,
				llmCalls,
			});
		let current = running([step(1000, true), step(2000, false)]);
		mockApi(routes(() => current));
		await renderApp("/generations/g1");
		const panel = await overview();
		const rows = () =>
			within(panel.getByRole("table", { name: "Steps" }))
				.getAllByRole("row")
				.slice(1);
		expect(rows()).toHaveLength(2);
		expect(rows()[1]).toHaveTextContent("running");

		current = running([step(1000, true), step(2000, true), step(3000, false)]);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(rows()).toHaveLength(3));
		expect(rows()[1]).not.toHaveTextContent("running");
		expect(rows()[2]).toHaveTextContent("running");
	});

	it("does not poll a finished generation", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const api = mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS * 3);
		expect(
			api.requests.filter((r) => r.path === "/api/generations/g1"),
		).toHaveLength(1);
	});

	it("fetches the raw data of the step chosen in Steps", async () => {
		const call = (n: number) =>
			llmCall({ call: n, startedAt: 1000 * (n + 1), finishedAt: null });
		const api = mockApi([
			...routes(() => snapshot({ llmCalls: [call(0), call(1)] })),
			[
				"GET",
				/^\/api\/generations\/g1\/calls\/(\d+)\/raw$/,
				({ params: [n] }) =>
					raw(
						Number(n),
						[
							{
								startedAt: 1000,
								responseChunks: [{ t: 5, data: `data: call ${n}\n\n` }],
							},
						],
						JSON.stringify({ call: Number(n) }),
					),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		// The last step's.
		const body = await screen.findByRole("region", { name: "Request body" });
		expect(body.textContent).toBe(JSON.stringify({ call: 1 }, null, 2));
		expect(screen.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
			"data: call 1\n\n",
		);
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/1/raw"]);
		expect(screen.queryByRole("combobox", { name: "LLM call" })).toBeNull();

		await chooseStep("Step 1 · stop");
		await waitFor(() =>
			expect(screen.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
				"data: call 0\n\n",
			),
		);
		expect(
			screen.getByRole("region", { name: "Request body" }).textContent,
		).toBe(JSON.stringify({ call: 0 }, null, 2));
		expect(rawPaths(api)).toEqual([
			"/api/generations/g1/calls/1/raw",
			"/api/generations/g1/calls/0/raw",
		]);
	});

	it("fetches the raw data only when its tab is opened", async () => {
		const api = mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		expect(rawPaths(api)).toEqual([]);
		await userEvent.click(screen.getByRole("tab", { name: "Raw data" }));
		await screen.findByText("Not recorded.");
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/0/raw"]);
	});

	it("lists the response chunks of each attempt under a heading", async () => {
		mockApi([
			...routes(() => snapshot()),
			[
				"GET",
				/^\/api\/generations\/g1\/calls\/0\/raw$/,
				() =>
					raw(0, [
						{ startedAt: 1000, responseChunks: [{ t: 2, data: "busy" }] },
						{
							startedAt: 1500,
							responseChunks: [
								{ t: 0, data: "chunk-a" },
								{ t: 4, data: "chunk-b" },
							],
						},
					]),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		expect(
			await screen.findByRole("heading", {
				name: "Attempt 1 of 2: response chunks (1)",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", {
				name: "Attempt 2 of 2: response chunks (2)",
			}),
		).toBeInTheDocument();
		const first = screen.getByRole("list", {
			name: "Response chunks of attempt 1",
		});
		expect(within(first).getAllByRole("listitem")).toHaveLength(1);
		expect(first).toHaveTextContent("#1 · 2 ms");
		const second = screen.getByRole("list", {
			name: "Response chunks of attempt 2",
		});
		expect(within(second).getAllByRole("listitem")).toHaveLength(2);
		expect(second).toHaveTextContent("#2 · 4 ms");
		expect(
			screen.getByRole("region", { name: "Attempt 2 chunk 1" }).textContent,
		).toBe("chunk-a");
		expect(screen.queryByRole("list", { name: "Response chunks" })).toBeNull();
	});

	it("shows a running generation's first step once it appears", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const running = (llmCalls: LlmCall[]) =>
			snapshot({
				status: "running",
				usage: null,
				finishReason: null,
				finishedAt: null,
				output: null,
				llmCalls,
			});
		let current = running([]);
		const api = mockApi(routes(() => current));
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await renderApp("/generations/g1");
		await overview();
		await openSteps(user);
		await screen.findByText("The first LLM call has not started yet.");
		expect(screen.queryByRole("tab", { name: "Raw data" })).toBeNull();
		expect(contextPaths(api)).toEqual([]);

		current = running([
			llmCall({
				finishedAt: null,
				attempts: [{ startedAt: 1000 }],
				finishReason: null,
				outputEnd: null,
			}),
		]);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		expect(
			await screen.findByRole("list", { name: "Input" }),
		).toBeInTheDocument();
		expect(contextPaths(api)).toEqual(["/api/generations/g1/calls/0/context"]);
		await user.click(screen.getByRole("tab", { name: "Raw data" }));
		expect(
			await screen.findByRole("heading", { name: "Request body" }),
		).toBeInTheDocument();
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/0/raw"]);
	});

	it("lists the response chunks without a joined view", async () => {
		mockApi([
			...routes(() => snapshot()),
			[
				"GET",
				/^\/api\/generations\/[^/]+\/calls\/\d+\/raw$/,
				() =>
					raw(0, [
						{
							startedAt: 1000,
							responseChunks: [
								{ t: 5, data: "chunk-a" },
								{ t: 9, data: "chunk-b" },
							],
						},
					]),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		const list = await screen.findByRole("list", { name: "Response chunks" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(2);
		expect(list).toHaveTextContent("#1 · 5 ms");
		expect(screen.queryByRole("button", { name: "Joined" })).toBeNull();
		expect(screen.queryByRole("button", { name: "List" })).toBeNull();
	});

	it("tells when the generation does not exist", async () => {
		mockApi(
			routes(
				() =>
					new Reply(404, {
						error: { code: "not_found", message: "Generation not found" },
					}),
			),
		);
		await renderApp("/generations/missing");
		expect(
			await screen.findByText("This generation does not exist."),
		).toBeInTheDocument();
		expect(screen.queryByRole("tab")).toBeNull();
	});
});

const fetchCall = (id: string, url: string) => ({
	type: "tool-call" as const,
	toolCallId: id,
	toolName: "web_fetch",
	input: { url },
});

const fetchResult = (id: string, title: string) => ({
	type: "tool-result" as const,
	toolCallId: id,
	toolName: "web_fetch",
	isError: false,
	output: { title },
});

// Two LLM calls asking for web_fetch, then the answer.
const toolOutput = [
	fetchCall("t1", "https://example.com/a"),
	fetchResult("t1", "Page A"),
	fetchCall("t2", "https://example.com/b"),
	fetchResult("t2", "Page B"),
	{ type: "text" as const, text: "The final answer" },
];

const toolCalls = [
	llmCall({ finishedAt: 1200, finishReason: "tool-calls", outputEnd: 1 }),
	llmCall({
		call: 1,
		startedAt: 1400,
		finishedAt: 1600,
		finishReason: "tool-calls",
		outputStart: 2,
		outputEnd: 3,
	}),
	llmCall({ call: 2, startedAt: 1800, outputStart: 4, outputEnd: 5 }),
];

const toolRuns = [
	toolRun({ toolCallId: "t1", callPart: 0, resultPart: 1, finishedAt: 1300 }),
	toolRun({
		call: 1,
		toolCallId: "t2",
		callPart: 2,
		resultPart: 3,
		finishedAt: 1700,
	}),
];

const question = contextMessage("user", "u1", "Look these up");

// What each LLM call was given: the question and the output so far.
function toolContext(call: number): ModelContext {
	const outputParts = toolOutput
		.slice(0, call * 2)
		.map((part, index) => ({ ref: { output: index }, part }));
	return {
		system: [{ source: "settings", text: "Be brief" }],
		tools: [
			{
				name: "web_fetch",
				description: "Fetch a web page",
				inputSchema: { type: "object" },
			},
		],
		toolChoice: "auto",
		messages:
			outputParts.length === 0
				? [question]
				: [
						question,
						{ role: "assistant", messageId: null, parts: outputParts },
					],
	};
}

function toolSnapshot(overrides: Partial<GenerationSnapshot> = {}) {
	return snapshot({
		output: toolOutput,
		llmCalls: toolCalls,
		toolRuns,
		...overrides,
	});
}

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
							llmCall({ startedAt: 1600, outputStart: 2, outputEnd: 3 }),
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
			within(output).getByRole("region", { name: "Output" }),
		).toHaveTextContent('"title": "Page A"');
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
				"500 tokens · estimated with a generic tokenizer · 300 tokens not broken down (files)",
			),
		).toBeInTheDocument();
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
