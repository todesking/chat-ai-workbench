import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { mockApi, renderApp } from "../../test-utils.tsx";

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
							(url.searchParams.get("deletedOnly") === "true"),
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
				r.url.searchParams.has("deletedOnly"),
		);
		expect(trashRequest?.url.searchParams.get("deletedOnly")).toBe("true");
		expect(trashRequest?.url.searchParams.has("includeDeleted")).toBe(false);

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

	it("tells when the trash is empty", async () => {
		mockApi();
		await renderApp("/settings/trash");
		expect(await screen.findByText("The trash is empty.")).toBeInTheDocument();
	});
});
