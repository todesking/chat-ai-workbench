import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { appEvents, mockApi, Reply, renderApp } from "../../test-utils.tsx";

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
		projectId: null,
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

	describe("deleting permanently", () => {
		function setup(purge: (id: string) => unknown) {
			let all = [
				conversation("gone", "Deleted chat", 1_700_000_000_000),
				conversation("other", "Another chat", 1_700_000_000_000),
			];
			const api = mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					({ url }) => ({
						items: url.searchParams.get("state") === "deleted" ? all : [],
						nextCursor: null,
					}),
				],
				[
					"POST",
					/^\/api\/conversations\/([^/]+)\/purge$/,
					({ params }) => {
						const id = params[0] ?? "";
						const result = purge(id);
						if (!(result instanceof Reply)) {
							all = all.filter((c) => c.id !== id);
						}
						return result;
					},
				],
			]);
			const trashLoads = () =>
				api.requests.filter(
					(r) => r.url.searchParams.get("state") === "deleted",
				).length;
			const purges = () =>
				api.requests.filter((r) => r.path.endsWith("/purge"));
			return { trashLoads, purges };
		}

		async function openConfirmation() {
			const list = within(
				await screen.findByRole("list", { name: "Deleted conversations" }),
			);
			const item = within(list.getByRole("listitem", { name: "Deleted chat" }));
			await userEvent.click(
				item.getByRole("button", { name: "Delete permanently" }),
			);
			const dialog = within(await screen.findByRole("dialog"));
			return { list, item, dialog };
		}

		it("sends nothing when the confirmation is cancelled", async () => {
			const { purges } = setup(() => undefined);
			await renderApp("/settings/trash");
			const { list, dialog } = await openConfirmation();
			expect(dialog.getByText("Deleted chat")).toBeInTheDocument();
			expect(dialog.getByText(/cannot be undone/)).toBeInTheDocument();
			expect(dialog.getByText(/Backups taken before now/)).toBeInTheDocument();

			await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(purges()).toEqual([]);
			expect(
				list.getByRole("listitem", { name: "Deleted chat" }),
			).toBeInTheDocument();
		});

		it("purges the conversation on confirmation and fetches the trash again", async () => {
			let release = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const { trashLoads, purges } = setup(async () => {
				await held;
				return undefined;
			});
			await renderApp("/settings/trash");
			const { list, item, dialog } = await openConfirmation();
			const loadsBefore = trashLoads();

			await userEvent.click(
				dialog.getByRole("button", { name: "Delete permanently" }),
			);
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			// The item's actions wait for the purge.
			expect(item.getByRole("button", { name: "Restore" })).toBeDisabled();
			expect(
				item.getByRole("button", { name: "Delete permanently" }),
			).toBeDisabled();
			const other = within(
				list.getByRole("listitem", { name: "Another chat" }),
			);
			expect(other.getByRole("button", { name: "Restore" })).toBeEnabled();

			release();
			await waitFor(() =>
				expect(
					list.queryByRole("listitem", { name: "Deleted chat" }),
				).toBeNull(),
			);
			expect(
				await screen.findByText("Conversation deleted permanently"),
			).toBeInTheDocument();
			expect(purges().map((r) => r.path)).toEqual([
				"/api/conversations/gone/purge",
			]);
			expect(trashLoads()).toBeGreaterThan(loadsBefore);
		});

		it("keeps the conversation when the purge fails", async () => {
			const { purges } = setup(
				() =>
					new Reply(409, {
						error: {
							code: "not_deleted",
							message: "conversation gone is not in the trash",
						},
					}),
			);
			await renderApp("/settings/trash");
			const { list, item, dialog } = await openConfirmation();

			await userEvent.click(
				dialog.getByRole("button", { name: "Delete permanently" }),
			);
			expect(
				await screen.findByText("conversation gone is not in the trash"),
			).toBeInTheDocument();
			expect(purges()).toHaveLength(1);
			await waitFor(() =>
				expect(item.getByRole("button", { name: "Restore" })).toBeEnabled(),
			);
			expect(
				list.getByRole("listitem", { name: "Deleted chat" }),
			).toBeInTheDocument();
		});
	});

	it("tells when the trash is empty", async () => {
		mockApi();
		await renderApp("/settings/trash");
		expect(await screen.findByText("The trash is empty.")).toBeInTheDocument();
	});
});
