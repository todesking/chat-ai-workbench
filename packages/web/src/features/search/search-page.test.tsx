import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchHit, SearchItem, SearchPage } from "../../api/types.ts";
import { conversation } from "../../test-fixtures.ts";
import {
	type ApiRequest,
	type ApiRoute,
	deferred,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

function hit(overrides: Partial<SearchHit> = {}): SearchHit {
	return {
		messageId: "m1",
		role: "user",
		createdAt: 1000,
		segments: [
			{ text: "How long is the ", match: false },
			{ text: "train", match: true },
			{ text: " to Kyoto?", match: false },
		],
		branch: "active",
		asideSource: null,
		...overrides,
	};
}

function item(
	id: string,
	overrides: Partial<Omit<SearchItem, "conversation">> = {},
	title: string | null = "Trip plans",
): SearchItem {
	return {
		conversation: conversation.summary(id, {
			title,
			createdAt: 1000,
			updatedAt: 2000,
		}),
		title: null,
		hitCount: 1,
		hits: [hit()],
		...overrides,
	};
}

function page(items: SearchItem[], nextCursor: string | null = null) {
	return { items, nextCursor } satisfies SearchPage;
}

function searchRoute(handler: (request: ApiRequest) => unknown): ApiRoute {
	return ["GET", /^\/api\/search$/, handler];
}

function searchRequests(requests: ApiRequest[]) {
	return requests
		.filter((request) => request.path === "/api/search")
		.map((request) => {
			const query = Object.fromEntries(request.url.searchParams);
			delete query.limit;
			return query;
		});
}

async function results() {
	return within(await screen.findByRole("list", { name: "Search results" }));
}

function searchOf(link: HTMLElement): Record<string, string> {
	const url = new URL(link.getAttribute("href") ?? "", "http://localhost");
	return Object.fromEntries(url.searchParams);
}

function pathOf(link: HTMLElement): string {
	return new URL(link.getAttribute("href") ?? "", "http://localhost").pathname;
}

describe("SearchPage", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("is opened from the sidebar's search box with its results", async () => {
		const api = mockApi([searchRoute(() => page([item("c1")]))]);
		const { router } = await renderApp("/");
		const box = await screen.findByRole("searchbox", {
			name: "Search conversations",
		});
		await userEvent.type(box, "train{Enter}");

		const list = await results();
		expect(router.state.location.pathname).toBe("/search");
		expect(router.state.location.search).toEqual({ q: "train" });
		expect(searchRequests(api.requests)).toEqual([{ q: "train" }]);
		expect(list.getByRole("link", { name: "Trip plans" })).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { level: 1, name: "Search" }),
		).toBeInTheDocument();
		expect(screen.getByRole("searchbox", { name: "Search query" })).toHaveValue(
			"train",
		);
		expect(
			screen.getByRole("searchbox", { name: "Search query" }),
		).toHaveFocus();
		expect(document.title).toContain("Search");
		// The sidebar shows the page's query.
		expect(box).toHaveValue("train");
	});

	it("does nothing on Enter in an empty sidebar search box", async () => {
		const api = mockApi([searchRoute(() => page([]))]);
		const { router } = await renderApp("/");
		await userEvent.type(
			await screen.findByRole("searchbox", { name: "Search conversations" }),
			"   {Enter}",
		);
		expect(router.state.location.pathname).toBe("/");
		expect(searchRequests(api.requests)).toEqual([]);
	});

	it("shows the title's matches, the hits' roles and branches", async () => {
		mockApi([
			searchRoute(() =>
				page([
					item(
						"c1",
						{
							title: [
								{ text: "Train", match: true },
								{ text: " times", match: false },
							],
							hitCount: 3,
							hits: [
								hit({ messageId: "m1" }),
								hit({
									messageId: "m2",
									role: "assistant",
									branch: "other",
									segments: [{ text: "Take the train", match: false }],
								}),
								hit({
									messageId: "m3",
									branch: "aside",
									asideSource: { id: "a1", onActiveBranch: true },
									segments: [{ text: "Which train?", match: false }],
								}),
							],
						},
						"Train times",
					),
				]),
			),
		]);
		await renderApp("/search?q=train");
		const list = await results();

		const title = list.getByRole("link", { name: "Train times" });
		expect(title.querySelector("mark")).toHaveTextContent(/^Train$/);
		expect(screen.getByText("3 hits")).toBeInTheDocument();

		const hits = within(list.getByRole("list", { name: "Hits" })).getAllByRole(
			"link",
		);
		expect(hits.map((link) => link.textContent)).toEqual([
			"UserHow long is the train to Kyoto?",
			"AssistantOther branchTake the train",
			"UserAsideWhich train?",
		]);
		expect(hits[0]?.querySelector("mark")).toHaveTextContent(/^train$/);
		expect(hits[1]?.querySelector("mark")).toBeNull();
		expect(screen.queryByText(/more$/)).toBeNull();
	});

	it("shows New conversation for a conversation without a title", async () => {
		mockApi([searchRoute(() => page([item("c1", {}, null)]))]);
		await renderApp("/search?q=train");
		const list = await results();
		expect(
			list.getByRole("link", { name: "New conversation" }),
		).toBeInTheDocument();
	});

	it("counts the hits beyond the shown ones", async () => {
		mockApi([
			searchRoute(() =>
				page([
					item("c1", {
						hitCount: 5,
						hits: [
							hit({ messageId: "m1" }),
							hit({ messageId: "m2" }),
							hit({ messageId: "m3" }),
						],
					}),
				]),
			),
		]);
		await renderApp("/search?q=train");
		await results();
		expect(screen.getByText("5 hits")).toBeInTheDocument();
		expect(screen.getByText("+2 more")).toBeInTheDocument();
	});

	it("links the title and each hit to the conversation", async () => {
		mockApi([
			searchRoute(() =>
				page([
					item("c1", {
						hitCount: 3,
						hits: [
							hit({ messageId: "m1" }),
							hit({ messageId: "m2", branch: "other" }),
							hit({
								messageId: "m3",
								branch: "aside",
								asideSource: { id: "a1", onActiveBranch: false },
							}),
						],
					}),
				]),
			),
		]);
		await renderApp("/search?q=train%20times");
		const list = await results();

		const title = list.getByRole("link", { name: "Trip plans" });
		expect(pathOf(title)).toBe("/c/c1");
		expect(searchOf(title)).toEqual({ q: "train times" });

		const hits = within(list.getByRole("list", { name: "Hits" })).getAllByRole(
			"link",
		);
		expect(hits.map(pathOf)).toEqual(["/c/c1", "/c/c1", "/c/c1"]);
		expect(hits.map(searchOf)).toEqual([
			{ hit: "m1", q: "train times" },
			{ m: "m2", hit: "m2", q: "train times" },
			{ m: "a1", aside: "m3", hit: "m3", q: "train times" },
		]);
	});

	it("loads more results", async () => {
		const api = mockApi([
			searchRoute((request) =>
				request.url.searchParams.get("cursor") === "cursor-1"
					? page([item("c2", {}, "Second page")])
					: page([item("c1")], "cursor-1"),
			),
		]);
		await renderApp("/search?q=train");
		await results();
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByText("Second page")).toBeInTheDocument();
		expect(screen.getByText("Trip plans")).toBeInTheDocument();
		expect(searchRequests(api.requests)).toEqual([
			{ q: "train" },
			{ q: "train", cursor: "cursor-1" },
		]);
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	});

	it("loads more results after a refetch that was running", async () => {
		let title = "Old title";
		let refetch: ReturnType<typeof deferred> | undefined;
		mockApi([
			searchRoute(async (request) => {
				if (request.url.searchParams.has("cursor")) {
					return page([item("c2", {}, "Second page")]);
				}
				await refetch?.promise;
				return page([item("c1", {}, title)], "cursor-1");
			}),
		]);
		const { router } = await renderApp("/search?q=train");
		await results();
		await router.navigate({ to: "/settings/general" });
		await waitFor(() =>
			expect(screen.queryByRole("list", { name: "Search results" })).toBeNull(),
		);

		title = "New title";
		refetch = deferred();
		await router.navigate({ to: "/search", search: { q: "train" } });
		await userEvent.click(
			await screen.findByRole("button", { name: "Load more" }),
		);
		expect(screen.getByRole("button", { name: "Loading..." })).toBeDisabled();
		refetch.resolve();
		expect(await screen.findByText("Second page")).toBeInTheDocument();
		expect(screen.getByText("New title")).toBeInTheDocument();
	});

	it("loads more of a new query while the previous one still does", async () => {
		const next = deferred();
		mockApi([
			searchRoute(async (request) => {
				const q = request.url.searchParams.get("q");
				if (request.url.searchParams.has("cursor")) {
					if (q === "aaa") await next.promise;
					return page([item(`${q}-2`, {}, `More ${q}`)]);
				}
				return page([item(`${q}-1`, {}, `About ${q}`)], "cursor-1");
			}),
		]);
		const { router } = await renderApp("/search?q=aaa");
		await results();
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(screen.getByRole("button", { name: "Loading..." })).toBeDisabled();

		await router.navigate({ to: "/search", search: { q: "bbb" } });
		expect(await screen.findByText("About bbb")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByText("More bbb")).toBeInTheDocument();
		next.resolve();
	});

	it("still waits to load more when going back to a query", async () => {
		let refetch: ReturnType<typeof deferred> | undefined;
		mockApi([
			searchRoute(async (request) => {
				const q = request.url.searchParams.get("q");
				if (request.url.searchParams.has("cursor")) {
					return page([item(`${q}-2`, {}, `More ${q}`)]);
				}
				if (q === "aaa") await refetch?.promise;
				return page([item(`${q}-1`, {}, `About ${q}`)], "cursor-1");
			}),
		]);
		const { router } = await renderApp("/search?q=aaa");
		await results();
		await router.navigate({ to: "/settings/general" });
		await waitFor(() =>
			expect(screen.queryByRole("list", { name: "Search results" })).toBeNull(),
		);
		refetch = deferred();
		await router.navigate({ to: "/search", search: { q: "aaa" } });
		await userEvent.click(
			await screen.findByRole("button", { name: "Load more" }),
		);

		await router.navigate({ to: "/search", search: { q: "bbb" } });
		expect(await screen.findByText("About bbb")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();

		await router.navigate({ to: "/search", search: { q: "aaa" } });
		expect(await screen.findByText("About aaa")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Loading..." })).toBeDisabled();
		refetch.resolve();
		expect(await screen.findByText("More aaa")).toBeInTheDocument();
	});

	it("keeps the results when the next page fails", async () => {
		mockApi([
			searchRoute((request) =>
				request.url.searchParams.has("cursor")
					? new Reply(400, {
							error: { code: "bad_request", message: "Broken" },
						})
					: page([item("c1")], "cursor-1"),
			),
		]);
		await renderApp("/search?q=train");
		await results();
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(
			await screen.findByText("Could not search: Broken"),
		).toBeInTheDocument();
		expect(screen.getByText("Trip plans")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
	});

	it("says when nothing matches", async () => {
		mockApi([searchRoute(() => page([]))]);
		await renderApp("/search?q=nothing");
		expect(
			await screen.findByText("No conversations match."),
		).toBeInTheDocument();
	});

	it("shows an error", async () => {
		mockApi([
			searchRoute(
				() =>
					new Reply(400, {
						error: { code: "invalid_query", message: "Too many terms" },
					}),
			),
		]);
		await renderApp("/search?q=a");
		expect(
			await screen.findByText("Could not search: Too many terms"),
		).toBeInTheDocument();
	});

	it("does not search without a term", async () => {
		const api = mockApi([searchRoute(() => page([]))]);
		const { router } = await renderApp("/search");
		expect(
			await screen.findByText(/Find conversations by words/),
		).toBeInTheDocument();

		await userEvent.type(
			screen.getByRole("searchbox", { name: "Search query" }),
			"  ",
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ q: "  " }),
		);
		expect(screen.getByText(/Find conversations by words/)).toBeInTheDocument();
		expect(searchRequests(api.requests)).toEqual([]);
	});

	it("searches as the query is typed and follows the URL", async () => {
		const api = mockApi([
			searchRoute((request) =>
				page([item("c1", {}, `About ${request.url.searchParams.get("q")}`)]),
			),
		]);
		const { router } = await renderApp("/search?q=train");
		const list = await results();
		expect(list.getByText("About train")).toBeInTheDocument();

		const box = screen.getByRole("searchbox", { name: "Search query" });
		await userEvent.type(box, " times");
		expect(await screen.findByText("About train times")).toBeInTheDocument();
		expect(router.state.location.search).toEqual({ q: "train times" });
		// Typing replaces the history entry rather than adding one.
		expect(router.history.length).toBe(1);
		expect(searchRequests(api.requests)).toEqual([
			{ q: "train" },
			{ q: "train times" },
		]);

		await router.navigate({ to: "/search", search: { q: "bus" } });
		expect(await screen.findByText("About bus")).toBeInTheDocument();
		expect(box).toHaveValue("bus");
		router.history.back();
		await waitFor(() => expect(box).toHaveValue("train times"));

		await userEvent.clear(box);
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(screen.getByText(/Find conversations by words/)).toBeInTheDocument();
	});
});
