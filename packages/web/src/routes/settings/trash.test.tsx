import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { appEvents, mockApi, renderApp } from "../../test-utils.tsx";

function conversation(
	id: string,
	title: string | null,
	deletedAt: number | null,
): ConversationSummary {
	return {
		id,
		title,
		createdAt: 1,
		updatedAt: 2,
		deletedAt,
		running: false,
		unseenResult: null,
	};
}

describe("trash page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("lists the deleted conversations and restores one", async () => {
		let all = [
			conversation("live", "Still here", null),
			conversation("gone", "Deleted chat", 1_700_000_000_000),
			conversation("untitled", null, 1_700_000_000_000),
		];
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				({ url }) => ({
					items: all.filter(
						(c) =>
							(c.deletedAt !== null) ===
							(url.searchParams.get("state") === "deleted"),
					),
					nextCursor: null,
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/([^/]+)\/restore$/,
				({ params }) => {
					all = all.map((c) =>
						c.id === params[0] ? { ...c, deletedAt: null } : c,
					);
					return all.find((c) => c.id === params[0]);
				},
			],
		]);
		await renderApp("/settings/trash");
		const list = within(
			await screen.findByRole("list", { name: "Deleted conversations" }),
		);
		expect(list.getAllByRole("listitem").map((li) => li.ariaLabel)).toEqual([
			"Deleted chat",
			"New conversation",
		]);
		const trashRequest = api.requests.find(
			(r) =>
				r.method === "GET" &&
				r.path === "/api/conversations" &&
				r.url.searchParams.has("state"),
		);
		expect(trashRequest?.url.searchParams.get("state")).toBe("deleted");

		await userEvent.click(
			within(list.getByRole("listitem", { name: "Deleted chat" })).getByRole(
				"button",
				{ name: "Restore" },
			),
		);
		await waitFor(() =>
			expect(list.queryByRole("listitem", { name: "Deleted chat" })).toBeNull(),
		);
		// The sidebar picks the restored conversation up again.
		const sidebar = within(
			screen.getByRole("region", { name: "Conversations" }),
		);
		expect(await sidebar.findByText("Deleted chat")).toBeInTheDocument();
		expect(api.requests.find((r) => r.method === "POST")?.path).toBe(
			"/api/conversations/gone/restore",
		);
	});

	it("loads the next page after a refetch that was running", async () => {
		let title = "Old title";
		let release = () => {};
		let held: Promise<void> | undefined;
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				async ({ url }) => {
					if (url.searchParams.get("state") !== "deleted") {
						return { items: [], nextCursor: null };
					}
					const cursor = url.searchParams.get("cursor");
					const first = conversation("a", title, 1);
					if (cursor === null) await held;
					return cursor === "next"
						? { items: [conversation("b", "Second", 1)], nextCursor: null }
						: { items: [first], nextCursor: "next" };
				},
			],
		]);
		const loads = () =>
			api.requests.filter((r) => r.url.searchParams.get("state") === "deleted")
				.length;
		await renderApp("/settings/trash");
		const list = within(
			await screen.findByRole("list", { name: "Deleted conversations" }),
		);
		await list.findByText("Old title");
		expect(loads()).toBe(1);

		held = new Promise<void>((resolve) => {
			release = resolve;
		});
		title = "New title";
		appEvents().onEvent({ type: "conversation", id: "a", detail: true });
		await waitFor(() => expect(loads()).toBe(2));
		await userEvent.click(screen.getByRole("button", { name: "Load more" }));
		release();
		expect(await list.findByText("New title")).toBeInTheDocument();
		expect(await list.findByText("Second")).toBeInTheDocument();
	});

	it("tells when the trash is empty", async () => {
		mockApi();
		await renderApp("/settings/trash");
		expect(await screen.findByText("The trash is empty.")).toBeInTheDocument();
	});
});
