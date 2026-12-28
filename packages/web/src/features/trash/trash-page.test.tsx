import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversation, project } from "../../test-fixtures.ts";
import {
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

describe("trash page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("lists the deleted conversations and restores one", async () => {
		let all = [
			conversation.summary("live", { title: "Still here" }),
			conversation.summary("gone", {
				title: "Deleted chat",
				deletedAt: 1_700_000_000_000,
			}),
			conversation.summary("untitled", {
				title: null,
				deletedAt: 1_700_000_000_000,
			}),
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
		await renderApp("/trash");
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
					const first = conversation.summary("a", { title, deletedAt: 1 });
					if (cursor === null) await held;
					return cursor === "next"
						? {
								items: [
									conversation.summary("b", { title: "Second", deletedAt: 1 }),
								],
								nextCursor: null,
							}
						: { items: [first], nextCursor: "next" };
				},
			],
		]);
		const loads = () =>
			api.requests.filter(
				(r) =>
					r.path === "/api/conversations" &&
					r.url.searchParams.get("state") === "deleted",
			).length;
		await renderApp("/trash");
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
				conversation.summary("gone", {
					title: "Deleted chat",
					deletedAt: 1_700_000_000_000,
				}),
				conversation.summary("other", {
					title: "Another chat",
					deletedAt: 1_700_000_000_000,
				}),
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
					(r) =>
						r.path === "/api/conversations" &&
						r.url.searchParams.get("state") === "deleted",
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
			await renderApp("/trash");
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
			await renderApp("/trash");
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
			await renderApp("/trash");
			const { list, item, dialog } = await openConfirmation();

			await userEvent.click(
				dialog.getByRole("button", { name: "Delete permanently" }),
			);
			await waitFor(() =>
				expect(shownToasts()).toEqual([
					[
						'Could not permanently delete the conversation "Deleted chat"',
						"conversation gone is not in the trash",
					],
				]),
			);
			expect(purges()).toHaveLength(1);
			await waitFor(() =>
				expect(item.getByRole("button", { name: "Restore" })).toBeEnabled(),
			);
			expect(
				list.getByRole("listitem", { name: "Deleted chat" }),
			).toBeInTheDocument();
		});
	});

	it.each([
		{ list: "Deleted conversations", path: "conversations" },
		{ list: "Deleted projects", path: "projects" },
	])(
		"keeps the buttons of every item being restored disabled: $list",
		async ({ list, path }) => {
			const deletedAt = 1_700_000_000_000;
			const held = deferred();
			const api = mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: ["First", "Second", "Third"].map((title) =>
							conversation.summary(title, { title, deletedAt }),
						),
						nextCursor: null,
					}),
				],
				[
					"GET",
					/^\/api\/projects$/,
					() => ({
						items: ["First", "Second", "Third"].map((name) =>
							project(name, { name, deletedAt }),
						),
					}),
				],
				[
					"POST",
					/\/restore$/,
					async () => {
						await held.promise;
						return new Reply(500, {
							error: { code: "internal", message: "Disk full" },
						});
					},
				],
			]);
			await renderApp("/trash");
			const items = within(await screen.findByRole("list", { name: list }));
			const button = (item: string, name: string) =>
				within(items.getByRole("listitem", { name: item })).getByRole(
					"button",
					{
						name,
					},
				);
			await userEvent.click(button("First", "Restore"));
			await userEvent.click(button("Second", "Restore"));
			await waitFor(() =>
				expect(
					api.requests.filter((r) => r.method === "POST").map((r) => r.path),
				).toEqual([
					`/api/${path}/First/restore`,
					`/api/${path}/Second/restore`,
				]),
			);
			for (const item of ["First", "Second"]) {
				expect(button(item, "Restore")).toBeDisabled();
				expect(button(item, "Delete permanently")).toBeDisabled();
			}
			expect(button("Third", "Restore")).toBeEnabled();

			held.resolve();
			await waitFor(() => {
				expect(button("First", "Restore")).toBeEnabled();
				expect(button("Second", "Restore")).toBeEnabled();
			});
		},
	);

	describe("failures", () => {
		const refuse = () =>
			new Reply(500, { error: { code: "internal", message: "Disk full" } });
		const deletedAt = 1_700_000_000_000;

		it.each([
			{
				list: "Deleted conversations",
				item: "New conversation",
				button: "Restore",
				told: 'Could not restore the conversation "New conversation"',
			},
			{
				list: "Deleted conversations",
				item: "New conversation",
				button: "Delete permanently",
				told: 'Could not permanently delete the conversation "New conversation"',
			},
			{
				list: "Deleted projects",
				item: "Garden",
				button: "Restore",
				told: 'Could not restore the project "Garden"',
			},
			{
				list: "Deleted projects",
				item: "Garden",
				button: "Delete permanently",
				told: 'Could not permanently delete the project "Garden"',
			},
		])("tells: $told", async ({ list, item, button, told }) => {
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [conversation.summary("c1", { title: null, deletedAt })],
						nextCursor: null,
					}),
				],
				[
					"GET",
					/^\/api\/projects$/,
					() => ({ items: [project("garden", { name: "Garden", deletedAt })] }),
				],
				["POST", /\/(restore|purge)$/, refuse],
			]);
			await renderApp("/trash");
			const items = within(await screen.findByRole("list", { name: list }));
			await userEvent.click(
				within(items.getByRole("listitem", { name: item })).getByRole(
					"button",
					{ name: button },
				),
			);
			if (button === "Delete permanently") {
				await userEvent.click(
					within(await screen.findByRole("dialog")).getByRole("button", {
						name: button,
					}),
				);
			}
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
		});
	});

	it("tells when the trash is empty", async () => {
		mockApi();
		await renderApp("/trash");
		expect(await screen.findByText("The trash is empty.")).toBeInTheDocument();
		expect(screen.queryByRole("list", { name: "Deleted projects" })).toBeNull();
		expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
	});

	describe("projects", () => {
		function setup() {
			let all = [
				project("live", { name: "Active project" }),
				project("garden", {
					name: "Garden",
					deletedAt: 1_700_000_000_000,
					conversationCount: 2,
					documentCount: 1,
				}),
				project("kitchen", {
					name: "Kitchen",
					conversationCount: 0,
					documentCount: 0,
					deletedAt: 1_700_000_000_000,
				}),
			];
			const api = mockApi([
				[
					"GET",
					/^\/api\/projects$/,
					({ url }) => ({
						items: all.filter(
							(p) =>
								(p.deletedAt !== null) ===
								(url.searchParams.get("state") === "deleted"),
						),
					}),
				],
				[
					"POST",
					/^\/api\/projects\/([^/]+)\/restore$/,
					({ params }) => {
						all = all.map((p) =>
							p.id === params[0] ? { ...p, deletedAt: null } : p,
						);
						return all.find((p) => p.id === params[0]);
					},
				],
				[
					"POST",
					/^\/api\/projects\/([^/]+)\/purge$/,
					({ params }) => {
						all = all.filter((p) => p.id !== params[0]);
						return undefined;
					},
				],
			]);
			const posts = () =>
				api.requests.filter((r) => r.method === "POST").map((r) => r.path);
			const conversationLoads = () =>
				api.requests.filter(
					(r) =>
						r.path === "/api/conversations" &&
						r.url.searchParams.get("state") === "deleted",
				).length;
			return { posts, conversationLoads };
		}

		async function projectList() {
			return within(
				await screen.findByRole("list", { name: "Deleted projects" }),
			);
		}

		it("lists the deleted projects above the conversations", async () => {
			setup();
			await renderApp("/trash");
			const list = await projectList();
			expect(list.getAllByRole("listitem").map((li) => li.ariaLabel)).toEqual([
				"Garden",
				"Kitchen",
			]);
			expect(list.getByRole("listitem", { name: "Garden" })).toHaveTextContent(
				/Deleted .+ · 2 conversations · 1 documentRestore/,
			);
			expect(list.getByRole("listitem", { name: "Kitchen" })).toHaveTextContent(
				/0 conversations · 0 documentsRestore/,
			);
			expect(
				screen.getByRole("heading", { name: "Projects" }),
			).toBeInTheDocument();
			expect(
				screen.getByRole("heading", { name: "Conversations" }),
			).toBeInTheDocument();
			expect(
				await screen.findByText("No deleted conversations."),
			).toBeInTheDocument();
			expect(screen.queryByText("The trash is empty.")).toBeNull();
		});

		it("restores a project", async () => {
			const { posts, conversationLoads } = setup();
			await renderApp("/trash");
			const list = await projectList();
			await screen.findByText("No deleted conversations.");
			const loadsBefore = conversationLoads();
			await userEvent.click(
				within(list.getByRole("listitem", { name: "Garden" })).getByRole(
					"button",
					{ name: "Restore" },
				),
			);
			expect(
				await screen.findByText('Project "Garden" restored'),
			).toBeInTheDocument();
			await waitFor(() =>
				expect(list.queryByRole("listitem", { name: "Garden" })).toBeNull(),
			);
			expect(posts()).toEqual(["/api/projects/garden/restore"]);
			// Its conversations come back to the lists.
			await waitFor(() =>
				expect(conversationLoads()).toBeGreaterThan(loadsBefore),
			);
			// The sidebar picks the restored project up again.
			const sidebar = within(screen.getByRole("region", { name: "Projects" }));
			expect(
				await sidebar.findByRole("link", { name: "Garden" }),
			).toBeInTheDocument();
		});

		it("deletes a project permanently after confirming", async () => {
			const { posts } = setup();
			await renderApp("/trash");
			const list = await projectList();
			const open = async () => {
				await userEvent.click(
					within(list.getByRole("listitem", { name: "Garden" })).getByRole(
						"button",
						{ name: "Delete permanently" },
					),
				);
				return within(await screen.findByRole("dialog"));
			};

			const dialog = await open();
			expect(dialog.getByText("Garden")).toBeInTheDocument();
			expect(
				dialog.getByText(
					/will be deleted with its 1 document and 2 conversations/,
				),
			).toHaveTextContent(/cannot be undone/);
			await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(posts()).toEqual([]);

			await userEvent.click(
				(await open()).getByRole("button", { name: "Delete permanently" }),
			);
			await waitFor(() =>
				expect(list.queryByRole("listitem", { name: "Garden" })).toBeNull(),
			);
			expect(
				await screen.findByText("Project deleted permanently"),
			).toBeInTheDocument();
			expect(posts()).toEqual(["/api/projects/garden/purge"]);
			expect(
				list.getByRole("listitem", { name: "Kitchen" }),
			).toBeInTheDocument();
		});

		it("keeps the confirmation while no project is left, until closed", async () => {
			let items = [project("garden", { name: "Garden", deletedAt: 1 })];
			mockApi([
				[
					"GET",
					/^\/api\/projects$/,
					({ url }) => ({
						items: url.searchParams.get("state") === "deleted" ? items : [],
					}),
				],
			]);
			await renderApp("/trash");
			// As another tab would change the trash.
			const setItems = (next: typeof items) => {
				items = next;
				appEvents().onEvent({ type: "project", projectId: "garden" });
			};
			await userEvent.click(
				(await projectList()).getByRole("button", {
					name: "Delete permanently",
				}),
			);
			const dialog = await screen.findByRole("dialog");
			setItems([]);
			expect(
				await screen.findByText("The trash is empty."),
			).toBeInTheDocument();
			expect(dialog).toBeInTheDocument();

			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
			setItems([project("kitchen", { name: "Kitchen", deletedAt: 1 })]);
			expect(
				await (await projectList()).findByRole("listitem", { name: "Kitchen" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("dialog")).toBeNull();
		});
	});
});
