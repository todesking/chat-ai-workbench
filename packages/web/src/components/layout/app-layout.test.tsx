import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { SIDEBAR_INLINE_QUERY } from "../../lib/use-media-query.ts";
import { mockApi, renderApp } from "../../test-utils.tsx";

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

function summary(id: string, title: string): ConversationSummary {
	return {
		id,
		title,
		createdAt: 1,
		updatedAt: 1,
		deletedAt: null,
		projectId: null,
		source: null,
		running: false,
		unseenResult: null,
	};
}

function mockConversations() {
	return mockApi([
		[
			"GET",
			/^\/api\/conversations$/,
			() => ({ items: [summary("a", "First chat")], nextCursor: null }),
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
});
