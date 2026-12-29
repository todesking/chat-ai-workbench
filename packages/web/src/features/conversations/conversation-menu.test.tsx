import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail } from "../../api/types.ts";
import { conversation, generation, project } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import {
	type ApiRequest,
	appEvents,
	expectNameInTooltip,
	expectSubmitError,
	menuItemVariants,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

const NAME = "Conversation actions";
const FERRIES = conversation.detail("a", {
	title: "Ferries",
	projectId: "pr1",
});

// A server with one conversation, which its operations change; `set` changes
// it as another tab would.
function mockServer(initial: ConversationDetail = FERRIES) {
	let detail = initial;
	const change = (changes: Partial<ConversationDetail>) => {
		if (detail.deletedAt !== null && changes.deletedAt === undefined) {
			return new Reply(404, {
				error: { code: "not_found", message: "No such conversation" },
			});
		}
		detail = { ...detail, ...changes };
		const { messages: _, ...rest } = detail;
		return rest;
	};
	const api = mockApi([
		[
			"GET",
			/^\/api\/conversations$/,
			() => ({
				items: detail.deletedAt === null ? [detail] : [],
				nextCursor: null,
			}),
		],
		["GET", /^\/api\/conversations\/a$/, () => detail],
		[
			"GET",
			/^\/api\/projects$/,
			() => ({
				items: [
					project("pr1", { name: "Coast" }),
					project("pr2", { name: "Travel" }),
				],
			}),
		],
		["GET", /^\/api\/projects\/pr1$/, () => project("pr1", { name: "Coast" })],
		["GET", /^\/api\/projects\/pr2$/, () => project("pr2", { name: "Travel" })],
		[
			"PATCH",
			/^\/api\/conversations\/a$/,
			({ body }: ApiRequest) => change({ ...Object(body) }),
		],
		[
			"DELETE",
			/^\/api\/conversations\/a$/,
			() => change({ deletedAt: Date.now() }),
		],
		[
			"POST",
			/^\/api\/conversations\/a\/restore$/,
			() => change({ deletedAt: null }),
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
	return {
		changes: () =>
			api.requests
				.filter((r) => r.method !== "GET")
				.map(({ method, path, body }) => ({ method, path, body })),
		set: (changes: Partial<ConversationDetail>) => {
			change(changes);
			appEvents().onEvent({ type: "conversation", id: "a", detail: true });
		},
	};
}

async function header() {
	const toc = await screen.findByRole("button", { name: "Table of contents" });
	return within(toc.closest("header") ?? document.body);
}

async function openMenu(user: UserEvent) {
	await user.click(await (await header()).findByRole("button", { name: NAME }));
}

async function choose(user: UserEvent, item: string) {
	await openMenu(user);
	await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("ConversationMenu", () => {
	afterEach(() => {
		streams.reset();
		vi.unstubAllGlobals();
	});

	it("offers what the sidebar's menu does, and tells its name", async () => {
		mockServer();
		await renderApp("/c/a");
		await expectNameInTooltip(
			await (await header()).findByRole("button", { name: NAME }),
			NAME,
		);
		await openMenu(userEvent.setup());
		expect(await menuItemVariants()).toEqual([
			["Rename…", "default"],
			["Regenerate title", "default"],
			["Move to project…", "default"],
			["Remove from project", "default"],
			["Delete", "destructive"],
		]);
	});

	it("renames the conversation", async () => {
		const server = mockServer();
		await renderApp("/c/a");
		const user = userEvent.setup();
		await choose(user, "Rename…");
		const title = await screen.findByRole("textbox", { name: "Title" });
		expect(title).toHaveValue("Ferries");
		await user.clear(title);
		await user.type(title, "Boats{Enter}");
		expect(
			await screen.findByRole("heading", { level: 1, name: "Boats" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(server.changes()).toEqual([
			{
				method: "PATCH",
				path: "/api/conversations/a",
				body: { title: "Boats" },
			},
		]);
	});

	it("moves the conversation to another project", async () => {
		const server = mockServer();
		await renderApp("/c/a");
		const user = userEvent.setup();
		await choose(user, "Move to project…");
		const dialog = within(
			await screen.findByRole("dialog", { name: "Move to project" }),
		);
		await user.click(await dialog.findByRole("option", { name: "Travel" }));
		expect(
			await (await header()).findByRole("link", { name: "Travel" }),
		).toHaveAttribute("href", "/p/pr2");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(server.changes().map((r) => r.body)).toEqual([{ projectId: "pr2" }]);
	});

	it("removes the conversation from its project, and does not offer it outside one", async () => {
		const server = mockServer();
		await renderApp("/c/a");
		const user = userEvent.setup();
		await choose(user, "Remove from project");
		const shown = await header();
		await waitFor(() =>
			expect(shown.queryByRole("link", { name: "Coast" })).toBeNull(),
		);
		expect(server.changes().map((r) => r.body)).toEqual([{ projectId: null }]);

		await openMenu(user);
		expect((await menuItemVariants()).map(([label]) => label)).toEqual([
			"Rename…",
			"Regenerate title",
			"Move to project…",
			"Delete",
		]);
	});

	it("deletes the conversation, going to the home page, and restores it from the toast", async () => {
		const server = mockServer();
		const { router } = await renderApp("/c/a");
		const user = userEvent.setup();
		await choose(user, "Delete");
		await waitFor(() => expect(router.state.location.pathname).toBe("/"));
		expect(await screen.findByText("Conversation deleted")).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.queryByRole("link", { name: /Ferries/ })).toBeNull(),
		);

		await user.click(screen.getByRole("button", { name: "Undo" }));
		expect(
			await screen.findByRole("link", { name: /Ferries/ }),
		).toBeInTheDocument();
		expect(server.changes().map((r) => `${r.method} ${r.path}`)).toEqual([
			"DELETE /api/conversations/a",
			"POST /api/conversations/a/restore",
		]);
	});

	it("is not there for a conversation in the trash", async () => {
		mockServer({ ...FERRIES, deletedAt: 1 });
		await renderApp("/c/a");
		const shown = await header();
		expect(
			await shown.findByRole("heading", { name: "Ferries" }),
		).toBeInTheDocument();
		expect(shown.getByRole("button", { name: "Generations" })).toBeVisible();
		expect(screen.queryByRole("button", { name: NAME })).toBeNull();
	});

	it("keeps an open dialog when the conversation is deleted elsewhere", async () => {
		const server = mockServer();
		await renderApp("/c/a");
		const user = userEvent.setup();
		await choose(user, "Rename…");
		const dialog = await screen.findByRole("dialog");
		await user.type(within(dialog).getByRole("textbox"), " draft");
		server.set({ deletedAt: 1 });
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: NAME, hidden: true }),
			).toBeNull(),
		);
		expect(within(dialog).getByRole("textbox")).toHaveValue("Ferries draft");
		await user.keyboard("{Enter}");
		await expectSubmitError(within(dialog), "No such conversation");
	});

	describe("Regenerate title", () => {
		const inSidebar = async (user: UserEvent) =>
			user.click(
				await screen.findByRole("button", { name: "Actions for Ferries" }),
			);

		it.each([
			{ from: "the header", start: openMenu, other: inSidebar },
			{ from: "the sidebar", start: inSidebar, other: openMenu },
		])(
			"disables the item of both menus when started from $from",
			async ({ start, other }) => {
				const server = mockServer();
				await renderApp("/c/a");
				const user = userEvent.setup();
				const item = () =>
					screen.findByRole("menuitem", { name: "Regenerate title" });
				await start(user);
				await user.click(await item());
				await waitFor(() => expect(streams.has("g1")).toBe(true));
				for (const open of [other, start]) {
					await open(user);
					expect(await item()).toHaveAttribute("aria-disabled", "true");
					await user.keyboard("{Escape}");
				}

				act(() => streams.emit("g1", { type: "aborted", content: null }));
				await other(user);
				expect(await item()).not.toHaveAttribute("aria-disabled");
				expect(server.changes()).toHaveLength(1);
			},
		);

		it("tells of its failure on another page", async () => {
			mockServer();
			const { router } = await renderApp("/c/a");
			await choose(userEvent.setup(), "Regenerate title");
			await waitFor(() => expect(streams.has("g1")).toBe(true));
			await act(() => router.navigate({ to: "/settings/general" }));
			await waitFor(() =>
				expect(screen.queryByRole("button", { name: NAME })).toBeNull(),
			);
			act(() =>
				streams.emit("g1", {
					type: "error",
					error: { code: "authentication_failed", message: "Invalid API key" },
					content: null,
				}),
			);
			await waitFor(() =>
				expect(shownToasts()).toEqual([
					['Could not regenerate the title of "Ferries"', "Invalid API key"],
				]),
			);
		});
	});
});
