import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SIDEBAR_INLINE_QUERY } from "../lib/use-media-query.ts";
import { conversation, generation } from "../test-fixtures.ts";
import { streams } from "../test-generation-streams.ts";
import { mockApi, Reply, renderApp, shownToasts } from "../test-utils.tsx";

vi.mock(
	"../api/generation-stream.ts",
	() => import("../test-generation-streams.ts"),
);

// Answers the sidebar's query as `inline` says; `resize` changes it and tells
// the lists subscribed to it.
function stubWidth(inline: boolean) {
	let matches = inline;
	const lists: EventTarget[] = [];
	vi.stubGlobal("matchMedia", (query: string) => {
		const list = Object.assign(new EventTarget(), {
			get matches() {
				return query === SIDEBAR_INLINE_QUERY && matches;
			},
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
		});
		lists.push(list);
		return list;
	});
	return {
		resize(next: boolean) {
			matches = next;
			act(() => {
				for (const list of lists) list.dispatchEvent(new Event("change"));
			});
		},
	};
}

function mockConversations() {
	return mockApi([
		[
			"GET",
			/^\/api\/conversations$/,
			() => ({
				items: [conversation.summary("a", { title: "First chat" })],
				nextCursor: null,
			}),
		],
	]);
}

function sidebarSheet() {
	return screen.queryByRole("dialog", { name: "Sidebar" });
}

describe("AppLayout", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the sidebar beside the page on a wide screen", async () => {
		stubWidth(true);
		mockConversations();
		await renderApp("/settings/general");
		expect(
			await screen.findByRole("link", { name: "First chat" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("region", { name: "Conversations" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Open sidebar" }),
		).not.toBeInTheDocument();
	});

	it("opens the sidebar in a sheet from the header on a narrow screen", async () => {
		stubWidth(false);
		mockConversations();
		await renderApp("/settings/general");
		const user = userEvent.setup();
		const open = await screen.findByRole("button", { name: "Open sidebar" });
		expect(
			screen.queryByRole("region", { name: "Conversations" }),
		).not.toBeInTheDocument();

		await user.click(open);
		const sheet = await screen.findByRole("dialog", { name: "Sidebar" });
		expect(
			await within(sheet).findByRole("link", { name: "First chat" }),
		).toBeInTheDocument();
		expect(
			within(sheet).getByRole("link", { name: "Settings" }),
		).toBeInTheDocument();

		await user.keyboard("{Escape}");
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
	});

	it("closes the sheet when a link in it opens another page", async () => {
		stubWidth(false);
		mockConversations();
		const { router } = await renderApp("/settings/general");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Open sidebar" }),
		);
		const sheet = await screen.findByRole("dialog", { name: "Sidebar" });

		await user.click(
			await within(sheet).findByRole("link", { name: "First chat" }),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/a"));
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
	});

	it("closes the sheet when a search from it opens the search page", async () => {
		stubWidth(false);
		mockConversations();
		const { router } = await renderApp("/settings/general");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Open sidebar" }),
		);
		const sheet = await screen.findByRole("dialog", { name: "Sidebar" });

		await user.type(
			within(sheet).getByRole("searchbox", { name: "Search conversations" }),
			"hello{Enter}",
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/search"));
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
	});

	it("closes the sheet on a link to the page already shown", async () => {
		stubWidth(false);
		mockConversations();
		const { router } = await renderApp("/trash");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Open sidebar" }),
		);
		const sheet = await screen.findByRole("dialog", { name: "Sidebar" });

		await user.click(within(sheet).getByRole("link", { name: "Trash" }));
		expect(router.state.location.pathname).toBe("/trash");
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
	});

	it("closes the sheet and shows the sidebar beside the page once the screen is wide", async () => {
		const width = stubWidth(false);
		mockConversations();
		await renderApp("/settings/general");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Open sidebar" }),
		);
		expect(
			await screen.findByRole("dialog", { name: "Sidebar" }),
		).toBeInTheDocument();

		width.resize(true);
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
		expect(
			screen.getByRole("region", { name: "Conversations" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Open sidebar" }),
		).not.toBeInTheDocument();

		width.resize(false);
		expect(
			await screen.findByRole("button", { name: "Open sidebar" }),
		).toBeInTheDocument();
		expect(sidebarSheet()).not.toBeInTheDocument();
	});

	it("tells of a title's failed regeneration after the sheet it was started from is closed", async () => {
		streams.reset();
		stubWidth(false);
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [conversation.summary("a", { title: "First chat" })],
					nextCursor: null,
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/a\/title-generations$/,
				() =>
					new Reply(
						202,
						generation.snapshot("g1", {
							conversationId: "a",
							purpose: "title",
							status: "running",
						}),
					),
			],
		]);
		await renderApp("/settings/general");
		const user = userEvent.setup();
		const openMenu = async () => {
			await user.click(
				await screen.findByRole("button", { name: "Open sidebar" }),
			);
			await user.click(
				await screen.findByRole("button", { name: "Actions for First chat" }),
			);
			return screen.findByRole("menuitem", { name: "Regenerate title" });
		};
		await user.click(await openMenu());
		await waitFor(() => expect(streams.has("g1")).toBe(true));
		await user.keyboard("{Escape}");
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());

		expect(await openMenu()).toHaveAttribute("aria-disabled", "true");
		await user.keyboard("{Escape}{Escape}");
		await waitFor(() => expect(sidebarSheet()).not.toBeInTheDocument());
		act(() =>
			streams.emit("g1", {
				type: "error",
				error: { code: "authentication_failed", message: "Invalid API key" },
				content: null,
			}),
		);
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not regenerate the title of "First chat"', "Invalid API key"],
			]),
		);
	});
});
