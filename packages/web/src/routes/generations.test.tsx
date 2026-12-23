import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	GenerationPage,
	GenerationSnapshot,
	GenerationSummary,
} from "../lib/api-types.ts";
import { REFRESH_DELAY_MS } from "../lib/app-event-refresh.ts";
import { formatTimestamp } from "../lib/generation-details.ts";
import {
	type ApiRequest,
	type ApiRoute,
	appEvents,
	mockApi,
	renderApp,
} from "../test-utils.tsx";

function summary(
	overrides: Partial<GenerationSummary> = {},
): GenerationSummary {
	return {
		id: "g1",
		conversationId: "c1",
		conversationTitle: "Trip plans",
		conversationDeleted: false,
		purpose: "reply",
		presetId: null,
		provider: "openai",
		model: "gpt-x",
		status: "complete",
		usage: { inputTokens: 12, outputTokens: 34 },
		finishReason: "stop",
		error: null,
		attemptCount: 1,
		startedAt: 1000,
		finishedAt: 2500,
		messageId: "a1",
		outputPreview: null,
		...overrides,
	};
}

function page(
	items: GenerationSummary[],
	nextCursor: string | null = null,
): GenerationPage {
	return { items, nextCursor };
}

function listRoute(handler: (request: ApiRequest) => GenerationPage): ApiRoute {
	return ["GET", /^\/api\/generations$/, handler];
}

function listRequests(requests: ApiRequest[]) {
	return requests.filter((request) => request.path === "/api/generations");
}

// The filters of the latest list request.
function lastQuery(requests: ApiRequest[]): Record<string, string> {
	const last = listRequests(requests).at(-1);
	if (last === undefined) throw new Error("no list request");
	const query = Object.fromEntries(last.url.searchParams);
	delete query.limit;
	return query;
}

async function table() {
	return within(await screen.findByRole("table", { name: "Generations" }));
}

function rowOf(text: string) {
	const row = screen.getByText(text).closest("tr");
	if (row === null) throw new Error(`no row for ${text}`);
	return row;
}

async function choose(label: string, option: string) {
	await userEvent.click(screen.getByRole("combobox", { name: label }));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

describe("generation list page", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("lists generations", async () => {
		mockApi([
			listRoute(() =>
				page([
					summary({
						id: "g2",
						conversationId: "c2",
						conversationTitle: null,
						conversationDeleted: true,
						purpose: "title",
						provider: "local",
						model: "small",
						status: "running",
						usage: null,
						finishedAt: null,
						attemptCount: 2,
					}),
					summary({ outputPreview: "Day one: Kyoto. Day two: Nara…" }),
				]),
			),
		]);
		await renderApp("/generations");
		const rows = (await table()).getAllByRole("row");
		expect(rows).toHaveLength(3);
		const cells = (row: HTMLElement) =>
			within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent);
		const [, running, complete] = rows;
		if (running === undefined || complete === undefined) throw new Error();
		expect(cells(running).slice(1)).toEqual([
			"running",
			"title",
			"small (local)",
			"New conversation",
			"",
			"running",
			"2",
			"",
		]);
		expect(within(running).getByLabelText("In the trash")).toBeInTheDocument();
		expect(cells(complete).slice(1)).toEqual([
			"complete",
			"reply",
			"gpt-x (openai)",
			"Trip plans",
			"12 / 34",
			"1.5 s",
			"",
			"Day one: Kyoto. Day two: Nara…",
		]);
		expect(
			within(complete).getByText("Day one: Kyoto. Day two: Nara…"),
		).toHaveAttribute("title", "Day one: Kyoto. Day two: Nara…");
		expect(within(complete).queryByLabelText("In the trash")).toBeNull();
		expect(within(complete).getAllByRole("link")[0]).toHaveAttribute(
			"title",
			formatTimestamp(1000),
		);
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	});

	it("shows an empty list", async () => {
		mockApi([listRoute(() => page([]))]);
		await renderApp("/generations");
		expect(await screen.findByText("No generations.")).toBeInTheDocument();
	});

	it("is linked from the sidebar", async () => {
		mockApi([listRoute(() => page([]))]);
		await renderApp("/");
		await userEvent.click(
			await screen.findByRole("link", { name: "Generations" }),
		);
		expect(
			await screen.findByRole("heading", { name: "Generations" }),
		).toBeInTheDocument();
	});

	it("requests the list with the purpose, status and trash filters", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		const { router } = await renderApp("/generations");
		await table();
		expect(lastQuery(api.requests)).toEqual({});

		await choose("Status", "error");
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({ status: "error" }),
		);
		await choose("Purpose", "title");
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				status: "error",
				purpose: "title",
			}),
		);
		await userEvent.click(
			screen.getByRole("switch", {
				name: "Include conversations in the trash",
			}),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				status: "error",
				purpose: "title",
				includeDeleted: "true",
			}),
		);
		expect(router.state.location.search).toEqual({
			status: "error",
			purpose: "title",
			includeDeleted: true,
		});

		await choose("Status", "All");
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				purpose: "title",
				includeDeleted: "true",
			}),
		);
	});

	it("ignores invalid filters in the URL", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		await renderApp("/generations?purpose=summary&status=done&model=gpt-x");
		await table();
		expect(lastQuery(api.requests)).toEqual({ model: "gpt-x" });
	});

	it("shows the conversation, provider and model filters as removable chips", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		const { router } = await renderApp(
			"/generations?conversationId=c1&provider=openai&model=gpt-x",
		);
		await table();
		expect(lastQuery(api.requests)).toEqual({
			conversationId: "c1",
			provider: "openai",
			model: "gpt-x",
		});
		const chips = within(screen.getByRole("list", { name: "Filters" }));
		expect(
			chips.getAllByRole("listitem").map((chip) => chip.textContent),
		).toEqual(["Conversation:Trip plans", "Provider:openai", "Model:gpt-x"]);

		await userEvent.click(
			chips.getByRole("button", { name: "Remove the model filter" }),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				conversationId: "c1",
				provider: "openai",
			}),
		);
		expect(router.state.location.search).toEqual({
			conversationId: "c1",
			provider: "openai",
		});

		await userEvent.click(
			screen.getByRole("button", { name: "Remove the conversation filter" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Remove the provider filter" }),
		);
		await waitFor(() => expect(lastQuery(api.requests)).toEqual({}));
		expect(screen.queryByRole("list", { name: "Filters" })).toBeNull();
	});

	it("fetches the conversation title for the chip when no row has it", async () => {
		const api = mockApi([
			listRoute(() => page([])),
			[
				"GET",
				/^\/api\/conversations\/c9$/,
				() => ({
					id: "c9",
					title: "Old chat",
					createdAt: 1,
					updatedAt: 1,
					deletedAt: 5,
					activeLeafId: null,
					defaultSettings: null,
					messages: [],
				}),
			],
		]);
		await renderApp("/generations?conversationId=c9");
		const chips = within(await screen.findByRole("list", { name: "Filters" }));
		expect(await chips.findByText("Old chat")).toBeInTheDocument();
		expect(
			api.requests.filter((r) => r.path === "/api/conversations/c9"),
		).toHaveLength(1);
	});

	it("does not fetch the conversation when a row has its title", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		await renderApp("/generations?conversationId=c1");
		await table();
		expect(
			within(screen.getByRole("list", { name: "Filters" })).getByText(
				"Trip plans",
			),
		).toBeInTheDocument();
		expect(
			api.requests.filter((r) => r.path.startsWith("/api/conversations/")),
		).toHaveLength(0);
	});

	it("filters by the model from a row", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		const { router } = await renderApp("/generations");
		await table();
		await userEvent.click(
			screen.getByRole("button", { name: "gpt-x (openai)" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Filter by this model" }),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				provider: "openai",
				model: "gpt-x",
			}),
		);
		// The row stays on the list.
		expect(router.state.location.pathname).toBe("/generations");
		expect(
			within(screen.getByRole("list", { name: "Filters" })).getByText("gpt-x"),
		).toBeInTheDocument();
	});

	it("filters by the provider from a row", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		await renderApp("/generations");
		await table();
		await userEvent.click(
			screen.getByRole("button", { name: "gpt-x (openai)" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", {
				name: "Filter by provider openai",
			}),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({ provider: "openai" }),
		);
	});

	it("filters by the model from the conversation's menu on a narrow screen", async () => {
		vi.stubGlobal("matchMedia", (query: string) =>
			Object.assign(new EventTarget(), { matches: false, media: query }),
		);
		const api = mockApi([listRoute(() => page([summary()]))]);
		await renderApp("/generations");
		await table();
		await userEvent.click(screen.getByRole("button", { name: "Trip plans" }));
		const menu = within(await screen.findByRole("menu"));
		expect(menu.getByText("gpt-x (openai)")).toBeInTheDocument();
		expect(
			menu.getByRole("menuitem", { name: "Filter by provider openai" }),
		).toBeInTheDocument();
		await userEvent.click(
			menu.getByRole("menuitem", { name: "Filter by this model" }),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				provider: "openai",
				model: "gpt-x",
			}),
		);
	});

	it("shows providers by their display names and filters by their IDs", async () => {
		const api = mockApi([
			listRoute(() => page([summary()])),
			[
				"GET",
				/^\/api\/providers$/,
				() => [{ id: "openai", name: "Work OpenAI", type: "openai" }],
			],
		]);
		await renderApp("/generations");
		await table();
		await userEvent.click(
			await screen.findByRole("button", { name: "gpt-x (Work OpenAI)" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", {
				name: "Filter by provider Work OpenAI",
			}),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({ provider: "openai" }),
		);
		const chips = within(screen.getByRole("list", { name: "Filters" }));
		expect(
			chips.getAllByRole("listitem").map((chip) => chip.textContent),
		).toEqual(["Provider:Work OpenAI"]);
	});

	it("filters by the conversation from a row", async () => {
		const api = mockApi([listRoute(() => page([summary()]))]);
		const { router } = await renderApp("/generations?status=complete");
		await table();
		await userEvent.click(screen.getByRole("button", { name: "Trip plans" }));
		await userEvent.click(
			await screen.findByRole("menuitem", {
				name: "Filter by this conversation",
			}),
		);
		await waitFor(() =>
			expect(lastQuery(api.requests)).toEqual({
				status: "complete",
				conversationId: "c1",
			}),
		);
		expect(router.state.location.pathname).toBe("/generations");
		expect(
			within(screen.getByRole("list", { name: "Filters" })).getByText(
				"Trip plans",
			),
		).toBeInTheDocument();
	});

	describe("an event while loading more", () => {
		// Two pages; the first has a generation running until `finish` is
		// called. Requests for a cursor ("" for the first page) wait while held.
		function pagedApi() {
			let status: GenerationSummary["status"] = "running";
			const held = new Map<string, Promise<void>>();
			const api = mockApi([
				[
					"GET",
					/^\/api\/generations$/,
					async ({ url }: ApiRequest) => {
						const cursor = url.searchParams.get("cursor") ?? "";
						const first = summary({ status });
						await held.get(cursor);
						return cursor === "next"
							? page([summary({ id: "g2", conversationTitle: "Second page" })])
							: page([first], "next");
					},
				],
			]);
			return {
				requests: () => listRequests(api.requests).length,
				hold: (cursor: string) => {
					let release = () => {};
					held.set(
						cursor,
						new Promise<void>((resolve) => {
							release = resolve;
						}),
					);
					return release;
				},
				finish: () => {
					status = "complete";
					appEvents().onEvent({
						type: "generation",
						id: "g1",
						conversationId: "c1",
					});
				},
			};
		}

		async function expectBothPagesUpToDate() {
			expect(await screen.findByText("Second page")).toBeInTheDocument();
			await waitFor(() =>
				expect(within(rowOf("Trip plans")).getByText("complete")).toBeVisible(),
			);
			expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		}

		it("loads the next page after a refetch that was running", async () => {
			const list = pagedApi();
			await renderApp("/generations");
			await table();
			const release = list.hold("");
			list.finish();
			await waitFor(() => expect(list.requests()).toBe(2));

			await userEvent.click(screen.getByRole("button", { name: "Load more" }));
			release();
			await expectBothPagesUpToDate();
		});

		it("refetches after the next page that was loading", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const list = pagedApi();
			await renderApp("/generations");
			await table();
			const release = list.hold("next");
			await userEvent.click(screen.getByRole("button", { name: "Load more" }));
			await waitFor(() => expect(list.requests()).toBe(2));

			list.finish();
			await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
			release();
			await expectBothPagesUpToDate();
		});
	});

	it("loads more with the next cursor", async () => {
		const api = mockApi([
			listRoute(({ url }) =>
				url.searchParams.get("cursor") === "cursor-1"
					? page([summary({ id: "g2", conversationTitle: "Second page" })])
					: page([summary()], "cursor-1"),
			),
		]);
		await renderApp("/generations?status=complete");
		await table();
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByText("Second page")).toBeInTheDocument();
		expect(screen.getByText("Trip plans")).toBeInTheDocument();
		expect(lastQuery(api.requests)).toEqual({
			status: "complete",
			cursor: "cursor-1",
		});
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	});

	it("fetches the list again when a generation starts or ends", async () => {
		let status: GenerationSummary["status"] = "running";
		const api = mockApi([
			listRoute(() =>
				page([
					summary({
						status,
						finishedAt: status === "running" ? null : 2500,
					}),
				]),
			),
		]);
		const loads = () => listRequests(api.requests).length;
		await renderApp("/generations");
		await table();
		expect(loads()).toBe(1);

		status = "complete";
		appEvents().onEvent({
			type: "generation",
			id: "g1",
			conversationId: "c1",
		});
		await waitFor(() =>
			expect(within(rowOf("Trip plans")).getByText("complete")).toBeVisible(),
		);
		expect(loads()).toBe(2);
	});
});

function snapshot(): GenerationSnapshot {
	return {
		id: "g1",
		conversationId: "c1",
		purpose: "reply",
		presetId: null,
		provider: "openai",
		model: "gpt-x",
		settings: { provider: "openai", model: "gpt-x" },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
		status: "complete",
		usage: null,
		finishReason: "stop",
		error: null,
		startedAt: 1000,
		finishedAt: 2500,
		messageId: "a1",
		previousGenerationId: null,
		previousVersionGenerationId: null,
		output: null,
		toolOptions: null,
		projectContext: null,
		llmCalls: [],
		toolRuns: [],
	};
}

const detailRoutes: ApiRoute[] = [
	["GET", /^\/api\/generations\/g1$/, () => snapshot()],
	[
		"GET",
		/^\/api\/generations\/g1\/calls\/0\/raw$/,
		() => ({ generationId: "g1", call: 0, requestBody: null, attempts: [] }),
	],
	["GET", /^\/api\/presets$/, () => []],
];

describe("navigation between the list and the details", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("opens a generation when its row is clicked and goes back with the filters", async () => {
		mockApi([listRoute(() => page([summary()])), ...detailRoutes]);
		const { router } = await renderApp("/generations?status=complete");
		await table();
		await userEvent.click(within(rowOf("Trip plans")).getByText("reply"));
		expect(
			await screen.findByRole("heading", { name: "Generation" }),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/generations/g1");

		const back = within(screen.getByRole("main")).getByRole("link", {
			name: "Generations",
		});
		expect(back).toHaveAttribute("href", "/generations?status=complete");
		await userEvent.click(back);
		await table();
		expect(router.state.location.pathname).toBe("/generations");
		expect(router.state.location.search).toEqual({ status: "complete" });
	});

	it("opens a generation from the link in the first cell", async () => {
		mockApi([listRoute(() => page([summary()])), ...detailRoutes]);
		const { router } = await renderApp("/generations");
		await table();
		const link = within(rowOf("Trip plans")).getAllByRole("link")[0];
		if (link === undefined) throw new Error("no link");
		expect(link).toHaveAttribute("href", "/generations/g1");
		await userEvent.click(link);
		await screen.findByRole("heading", { name: "Generation" });
		expect(router.state.location.pathname).toBe("/generations/g1");
	});

	it("links to the unfiltered list from a generation opened directly", async () => {
		mockApi(detailRoutes);
		await renderApp("/generations/g1");
		await screen.findByRole("heading", { name: "Generation" });
		expect(
			within(screen.getByRole("main")).getByRole("link", {
				name: "Generations",
			}),
		).toHaveAttribute("href", "/generations");
	});

	it("links from the conversation header to its generations", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				() => ({
					id: "c1",
					title: "Trip plans",
					createdAt: 1,
					updatedAt: 1,
					deletedAt: null,
					running: false,
					unseenResult: null,
					activeLeafId: null,
					defaultSettings: null,
					messages: [],
				}),
			],
		]);
		await renderApp("/c/c1");
		const header = (
			await screen.findByRole("heading", { name: "Trip plans" })
		).closest("header");
		if (header === null) throw new Error("no header");
		expect(
			within(header).getByRole("link", { name: "Generations" }),
		).toHaveAttribute("href", "/generations?conversationId=c1");
	});
});
