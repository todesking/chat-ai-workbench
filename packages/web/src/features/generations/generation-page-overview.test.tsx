import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { llmCall, project, toolRun } from "../../test-fixtures.ts";
import { type ApiRoute, mockApi, renderApp } from "../../test-utils.tsx";
import { field, overview, routes, snapshot } from "./generation-test-utils.ts";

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
		expect(field(fields, "Status")).toBe("Complete");
		expect(field(fields, "Purpose")).toBe("Reply");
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
				items: ids.map((id) => project(id, { name: "Research (renamed)" })),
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
		expect(within(fields).getByText("Failed")).toHaveClass("text-destructive");
		expect(field(fields, "Purpose")).toBe("Title");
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
							startedAt: 1000,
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
							finishReason: "stop",
							outputStart: 4,
							outputEnd: 5,
						}),
					],
					toolRuns: [
						toolRun({
							toolName: "web_fetch",
							toolCallId: "t1",
							callPart: 0,
							resultPart: 2,
							startedAt: 1500,
							finishedAt: 2700,
							isError: false,
						}),
						toolRun({
							toolName: "web_fetch",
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
							finishReason: "stop",
							outputStart: 4,
							outputEnd: 5,
						}),
					],
					toolRuns: [
						toolRun({
							toolName: "web_fetch",
							call: null,
							toolCallId: "app_1",
							callPart: 0,
							resultPart: 2,
							startedAt: 1000,
							finishedAt: 1400,
							isError: false,
						}),
						toolRun({
							toolName: "web_fetch",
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
});
