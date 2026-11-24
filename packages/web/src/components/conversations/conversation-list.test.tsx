import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp } from "../../test-utils.tsx";

const DAY = 24 * 60 * 60 * 1000;

function summary(id: string, title: string | null, updatedAt: number) {
	return { id, title, createdAt: updatedAt, updatedAt, deletedAt: null };
}

describe("ConversationList", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("groups conversations by date and labels untitled ones", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						summary("a", "Recent chat", now),
						summary("b", null, now - 30 * DAY),
					],
					nextCursor: null,
				}),
			],
		]);
		await renderApp("/settings/providers");
		const conversations = screen.getByRole("region", {
			name: "Conversations",
		});
		const today = await within(conversations).findByRole("region", {
			name: "Today",
		});
		expect(
			within(today).getByRole("link", { name: /Recent chat/ }),
		).toHaveAttribute("href", "/c/a");
		const older = within(conversations).getByRole("region", { name: "Older" });
		expect(
			within(older).getByRole("link", { name: /New conversation/ }),
		).toHaveAttribute("href", "/c/b");
	});

	it("loads the next page", async () => {
		const now = Date.now();
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				({ url }) =>
					url.searchParams.get("cursor") === "next"
						? { items: [summary("b", "Second", now - DAY)], nextCursor: null }
						: { items: [summary("a", "First", now)], nextCursor: "next" },
			],
		]);
		await renderApp("/settings/providers");
		await userEvent.click(
			await screen.findByRole("button", { name: "Load more" }),
		);
		expect(
			await screen.findByRole("link", { name: /Second/ }),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		expect(
			api.requests
				.filter((r) => r.path === "/api/conversations")
				.map((r) => r.url.searchParams.get("cursor")),
		).toEqual([null, "next"]);
	});

	it("deletes a conversation and restores it from the toast", async () => {
		const now = Date.now();
		let deleted = false;
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: deleted ? [] : [summary("a", "Doomed", now)],
					nextCursor: null,
				}),
			],
			[
				"DELETE",
				/^\/api\/conversations\/([^/]+)$/,
				() => {
					deleted = true;
					return { ...summary("a", "Doomed", now), deletedAt: now };
				},
			],
			[
				"POST",
				/^\/api\/conversations\/([^/]+)\/restore$/,
				() => {
					deleted = false;
					return summary("a", "Doomed", now);
				},
			],
		]);
		const { router } = await renderApp("/settings/providers");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Actions for Doomed" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
		expect(await screen.findByText("Conversation deleted")).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByRole("link", { name: /Doomed/ })).toBeNull(),
		);
		expect(router.state.location.pathname).toBe("/settings/providers");

		await user.click(screen.getByRole("button", { name: "Undo" }));
		expect(
			await screen.findByRole("link", { name: /Doomed/ }),
		).toBeInTheDocument();
		expect(
			api.requests
				.filter((r) => r.method !== "GET")
				.map((r) => `${r.method} ${r.path}`),
		).toEqual([
			"DELETE /api/conversations/a",
			"POST /api/conversations/a/restore",
		]);
	});

	it("leaves the conversation when it is deleted", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({ items: [summary("a", "Open", now)], nextCursor: null }),
			],
			[
				"GET",
				/^\/api\/conversations\/a$/,
				() => ({
					...summary("a", "Open", now),
					activeLeafId: null,
					defaultSettings: null,
					messages: [],
				}),
			],
			[
				"DELETE",
				/^\/api\/conversations\/a$/,
				() => ({ ...summary("a", "Open", now), deletedAt: now }),
			],
		]);
		const { router } = await renderApp("/c/a");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Actions for Open" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	});
});
