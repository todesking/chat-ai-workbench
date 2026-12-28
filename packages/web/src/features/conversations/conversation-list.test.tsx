import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REFRESH_DELAY_MS } from "../../api/app-event-refresh.ts";
import type { ConversationSummary } from "../../api/types.ts";
import { conversation, generation, project } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import {
	type ApiRequest,
	appEvents,
	deferred,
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

// Sends a terminal event, which ends the stream.

function titleGeneration(id: string, conversationId: string) {
	return generation.snapshot(id, {
		conversationId,
		purpose: "title",
		status: "running",
		finishReason: null,
		finishedAt: null,
		messageId: null,
		output: null,
	});
}

const DAY = 24 * 60 * 60 * 1000;

describe("ConversationList", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("marks running replies and unseen results", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						conversation.summary("a", {
							title: "Busy",
							updatedAt: now,
							running: true,
							unseenResult: "error",
						}),
						conversation.summary("b", {
							title: "Answered",
							updatedAt: now,
							unseenResult: "complete",
						}),
						conversation.summary("c", {
							title: "Failed",
							updatedAt: now,
							unseenResult: "error",
						}),
						conversation.summary("d", { title: "Quiet", updatedAt: now }),
					],
					nextCursor: null,
				}),
			],
		]);
		await renderApp("/settings/providers");
		const list = screen.getByRole("region", { name: "Conversations" });
		const link = (title: string) =>
			within(list).getByRole("link", { name: new RegExp(title) });
		await within(list).findByRole("link", { name: /Busy/ });
		expect(link("Busy")).toHaveAccessibleName("Generating Busy");
		expect(link("Answered")).toHaveAccessibleName("New reply Answered");
		expect(link("Failed")).toHaveAccessibleName("Reply failed Failed");
		expect(link("Quiet")).toHaveAccessibleName("Quiet");
		expect(link("Busy")).toHaveAttribute("title", "Busy");
	});

	it("shows no unseen result for the open conversation", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						conversation.summary("c1", {
							title: "Open",
							updatedAt: now,
							unseenResult: "complete",
						}),
						conversation.summary("c2", {
							title: "Busy",
							updatedAt: now,
							running: true,
						}),
					],
					nextCursor: null,
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/(c1|c2)$/,
				({ params }) =>
					conversation.detail(params[0] ?? "", {
						title: params[0] ?? "",
						updatedAt: now,
					}),
			],
		]);
		await renderApp("/c/c1");
		const list = screen.getByRole("region", { name: "Conversations" });
		expect(
			await within(list).findByRole("link", { name: "Open" }),
		).toBeInTheDocument();
		await userEvent.click(within(list).getByRole("link", { name: /Busy/ }));
		expect(
			await within(list).findByRole("link", { name: "New reply Open" }),
		).toBeInTheDocument();
		// A running reply is shown even in the open conversation.
		expect(
			within(list).getByRole("link", { name: "Generating Busy" }),
		).toBeInTheDocument();
	});

	it("follows a running reply through events", async () => {
		const now = Date.now();
		let status: Pick<ConversationSummary, "running" | "unseenResult"> = {
			running: false,
			unseenResult: null,
		};
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						conversation.summary("a", {
							title: "Chat",
							updatedAt: now,
							...status,
						}),
					],
					nextCursor: null,
				}),
			],
		]);
		await renderApp("/settings/providers");
		await screen.findByRole("link", { name: "Chat" });

		status = { running: true, unseenResult: null };
		appEvents().onEvent({ type: "conversation", id: "a", detail: true });
		expect(
			await screen.findByRole("link", { name: "Generating Chat" }),
		).toBeInTheDocument();

		status = { running: false, unseenResult: "complete" };
		appEvents().onEvent({ type: "conversation", id: "a", detail: true });
		expect(
			await screen.findByRole("link", { name: "New reply Chat" }),
		).toBeInTheDocument();
	});

	describe("an event while loading more", () => {
		// Two pages; the first has a reply running until `finish` is called.
		// Requests for a cursor ("" for the first page) wait while held.
		function pagedApi() {
			const now = Date.now();
			let running = true;
			const held = new Map<string, Promise<void>>();
			const api = mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					async ({ url }: ApiRequest) => {
						const cursor = url.searchParams.get("cursor") ?? "";
						const status = {
							running,
							unseenResult: running ? null : "complete",
						} as const;
						await held.get(cursor);
						return cursor === "next"
							? {
									items: [
										conversation.summary("b", {
											title: "Second",
											updatedAt: now - 1000,
										}),
									],
									nextCursor: null,
								}
							: {
									items: [
										conversation.summary("a", {
											title: "Busy",
											updatedAt: now,
											...status,
										}),
									],
									nextCursor: "next",
								};
					},
				],
			]);
			const requests = () =>
				api.requests.filter((r) => r.path === "/api/conversations").length;
			return {
				requests,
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
					running = false;
					appEvents().onEvent({ type: "conversation", id: "a", detail: true });
				},
			};
		}

		async function expectBothPagesUpToDate() {
			expect(
				await screen.findByRole("link", { name: "New reply Busy" }),
			).toBeInTheDocument();
			expect(
				await screen.findByRole("link", { name: "Second" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		}

		it("loads the next page after a refetch that was running", async () => {
			const list = pagedApi();
			await renderApp("/settings/providers");
			await screen.findByRole("link", { name: "Generating Busy" });
			const release = list.hold("");
			const before = list.requests();
			list.finish();
			await waitFor(() => expect(list.requests()).toBe(before + 1));

			await userEvent.click(screen.getByRole("button", { name: "Load more" }));
			release();
			await expectBothPagesUpToDate();
		});

		it("refetches after the next page that was loading", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const list = pagedApi();
			await renderApp("/settings/providers");
			await screen.findByRole("link", { name: "Generating Busy" });
			const release = list.hold("next");
			const before = list.requests();
			await userEvent.click(screen.getByRole("button", { name: "Load more" }));
			await waitFor(() => expect(list.requests()).toBe(before + 1));

			list.finish();
			await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
			release();
			await expectBothPagesUpToDate();
		});
	});

	it("groups conversations by date and labels untitled ones", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						conversation.summary("a", { title: "Recent chat", updatedAt: now }),
						conversation.summary("b", {
							title: null,
							updatedAt: now - 30 * DAY,
						}),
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
			within(today).getByRole("link", { name: "Recent chat" }),
		).toHaveAttribute("href", "/c/a");
		const older = within(conversations).getByRole("region", {
			name: new Date(now - 30 * DAY).toLocaleDateString(undefined, {
				year:
					new Date(now - 30 * DAY).getFullYear() === new Date(now).getFullYear()
						? undefined
						: "numeric",
				month: "short",
				day: "numeric",
			}),
		});
		expect(
			within(older).getByRole("link", { name: "New conversation" }),
		).toHaveAttribute("href", "/c/b");
	});

	it("puts the same day on different pages under one heading", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				({ url }) =>
					url.searchParams.get("cursor") === "next"
						? {
								items: [
									conversation.summary("b", {
										title: "Second",
										updatedAt: now - 1000,
									}),
								],
								nextCursor: null,
							}
						: {
								items: [
									conversation.summary("a", { title: "First", updatedAt: now }),
								],
								nextCursor: "next",
							},
			],
		]);
		await renderApp("/settings/providers");
		await userEvent.click(
			await screen.findByRole("button", { name: "Load more" }),
		);
		await screen.findByRole("link", { name: "Second" });
		expect(screen.getAllByRole("region", { name: "Today" })).toHaveLength(1);
	});

	it("loads the next page", async () => {
		const now = Date.now();
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				({ url }) =>
					url.searchParams.get("cursor") === "next"
						? {
								items: [
									conversation.summary("b", {
										title: "Second",
										updatedAt: now - DAY,
									}),
								],
								nextCursor: null,
							}
						: {
								items: [
									conversation.summary("a", { title: "First", updatedAt: now }),
								],
								nextCursor: "next",
							},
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

	describe("failures", () => {
		const broken = new Reply(400, {
			error: { code: "bad_request", message: "Broken" },
		});

		// Two pages, of which those in `failing` (by cursor, "" for the first)
		// are answered with an error.
		function failingApi(failing: Set<string>) {
			const now = Date.now();
			return mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					({ url }) => {
						const cursor = url.searchParams.get("cursor") ?? "";
						if (failing.has(cursor)) return broken;
						return cursor === "next"
							? {
									items: [
										conversation.summary("b", {
											title: "Second",
											updatedAt: now - 1000,
										}),
									],
									nextCursor: null,
								}
							: {
									items: [
										conversation.summary("a", {
											title: "First",
											updatedAt: now,
										}),
									],
									nextCursor: "next",
								};
					},
				],
			]);
		}

		it("shows only the error when the first load fails", async () => {
			failingApi(new Set([""]));
			await renderApp("/settings/general");
			expect(
				await screen.findByText("Could not load conversations: Broken"),
			).toBeInTheDocument();
			expect(screen.queryByText("No conversations yet")).toBeNull();
			expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		});

		it("keeps the loaded items when fetching them again fails", async () => {
			const failing = new Set<string>();
			failingApi(failing);
			await renderApp("/settings/general");
			await screen.findByRole("link", { name: "First" });
			failing.add("");
			appEvents().onEvent({ type: "conversation", id: "a", detail: false });
			expect(
				await screen.findByText("Could not load conversations: Broken"),
			).toBeInTheDocument();
			expect(screen.getByRole("link", { name: "First" })).toBeInTheDocument();

			failing.clear();
			appEvents().onEvent({ type: "conversation", id: "a", detail: false });
			await waitFor(() =>
				expect(screen.queryByText(/Could not load/)).toBeNull(),
			);
			expect(screen.getByRole("link", { name: "First" })).toBeInTheDocument();
		});

		it("keeps the loaded items when the next page fails, and loads it again only by hand", async () => {
			// The end of the list is always in view.
			vi.stubGlobal(
				"IntersectionObserver",
				class {
					readonly callback: (entries: { isIntersecting: boolean }[]) => void;
					constructor(
						callback: (entries: { isIntersecting: boolean }[]) => void,
					) {
						this.callback = callback;
					}
					observe() {
						queueMicrotask(() => this.callback([{ isIntersecting: true }]));
					}
					disconnect() {}
				},
			);
			const failing = new Set(["next"]);
			const api = failingApi(failing);
			await renderApp("/settings/general");
			expect(
				await screen.findByText("Could not load conversations: Broken"),
			).toBeInTheDocument();
			expect(screen.getByRole("link", { name: "First" })).toBeInTheDocument();
			const more = screen.getByRole("button", { name: "Load more" });
			await waitFor(() => expect(more).toBeEnabled());
			await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
			expect(
				api.requests.filter((r) => r.url.searchParams.has("cursor")),
			).toHaveLength(1);

			failing.clear();
			await userEvent.click(more);
			expect(
				await screen.findByRole("link", { name: "Second" }),
			).toBeInTheDocument();
			expect(screen.getByRole("link", { name: "First" })).toBeInTheDocument();
			expect(screen.queryByText(/Could not load/)).toBeNull();
		});
	});

	it("deletes a conversation and restores it from the toast", async () => {
		const now = Date.now();
		let deleted = false;
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: deleted
						? []
						: [conversation.summary("a", { title: "Doomed", updatedAt: now })],
					nextCursor: null,
				}),
			],
			[
				"DELETE",
				/^\/api\/conversations\/([^/]+)$/,
				() => {
					deleted = true;
					return conversation.summary("a", {
						title: "Doomed",
						updatedAt: now,
						deletedAt: now,
					});
				},
			],
			[
				"POST",
				/^\/api\/conversations\/([^/]+)\/restore$/,
				() => {
					deleted = false;
					return conversation.summary("a", { title: "Doomed", updatedAt: now });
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

	describe("an operation that fails after its conversation has left the list", () => {
		// The conversation "a", titled "Doomed", until it is `gone`. The requests
		// matching `refused` fail once `held` resolves.
		function setup(refused: RegExp) {
			const held = deferred();
			let gone = false;
			const removed = () => {
				gone = true;
				return conversation.summary("a", { title: "Doomed", deletedAt: 1 });
			};
			const refuse = async () => {
				await held.promise;
				return new Reply(500, {
					error: { code: "internal", message: "Disk full" },
				});
			};
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: gone
							? []
							: [
									conversation.summary("a", {
										title: "Doomed",
										projectId: "pr1",
									}),
								],
						nextCursor: null,
					}),
				],
				["DELETE", /^\/api\/conversations\/a$/, removed],
				["DELETE", refused, refuse],
				["PATCH", refused, refuse],
				["POST", refused, refuse],
			]);
			return { held, removed };
		}

		async function choose(item: string) {
			await renderApp("/settings/providers");
			await userEvent.click(
				await screen.findByRole("button", { name: "Actions for Doomed" }),
			);
			await userEvent.click(
				await screen.findByRole("menuitem", { name: item }),
			);
		}

		const leftList = () =>
			waitFor(() =>
				expect(screen.queryByRole("link", { name: /Doomed/ })).toBeNull(),
			);

		it.each([
			{
				item: "Delete",
				told: 'Could not delete the conversation "Doomed"',
			},
			{
				item: "Remove from project",
				told: 'Could not remove the conversation "Doomed" from its project',
			},
			{
				item: "Regenerate title",
				told: 'Could not regenerate the title of "Doomed"',
			},
		])("is told by its title: $item", async ({ item, told }) => {
			const { held, removed } = setup(
				/^\/api\/conversations\/a(\/title-generations)?$/,
			);
			await choose(item);
			// Deleted elsewhere.
			removed();
			appEvents().onEvent({ type: "conversation", id: "a", detail: true });
			await leftList();
			expect(shownToasts()).toEqual([]);
			held.resolve();
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
		});

		it("is told by its title: Undo", async () => {
			const { held } = setup(/^\/api\/conversations\/a\/restore$/);
			await choose("Delete");
			const undo = await screen.findByRole("button", { name: "Undo" });
			await leftList();
			await userEvent.click(undo);
			held.resolve();
			await waitFor(() =>
				expect(
					shownToasts().filter(([title]) => title !== "Conversation deleted"),
				).toEqual([
					['Could not restore the conversation "Doomed"', "Disk full"],
				]),
			);
		});
	});

	it("leaves the conversation when it is deleted", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [conversation.summary("a", { title: "Open", updatedAt: now })],
					nextCursor: null,
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/a$/,
				() => conversation.detail("a", { title: "Open", updatedAt: now }),
			],
			[
				"DELETE",
				/^\/api\/conversations\/a$/,
				() =>
					conversation.summary("a", {
						title: "Open",
						updatedAt: now,
						deletedAt: now,
					}),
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

	describe("Regenerate title", () => {
		afterEach(() => {
			streams.reset();
			vi.restoreAllMocks();
		});

		async function openMenu(title: string) {
			const user = userEvent.setup();
			await user.click(
				await screen.findByRole("button", { name: `Actions for ${title}` }),
			);
			return {
				user,
				item: await screen.findByRole("menuitem", {
					name: "Regenerate title",
				}),
			};
		}

		it("starts a title generation and shows the new title when it ends", async () => {
			const now = Date.now();
			let title = "Old title";
			const api = mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [conversation.summary("a", { title, updatedAt: now })],
						nextCursor: null,
					}),
				],
				[
					"POST",
					/^\/api\/conversations\/([^/]+)\/title-generations$/,
					({ params }) =>
						new Reply(202, titleGeneration("g1", params[0] ?? "")),
				],
			]);
			await renderApp("/settings/providers");
			const { user, item } = await openMenu("Old title");
			await user.click(item);
			await waitFor(() => expect(streams.has("g1")).toBe(true));
			expect(
				api.requests
					.filter((r) => r.method !== "GET")
					.map((r) => `${r.method} ${r.path}`),
			).toEqual(["POST /api/conversations/a/title-generations"]);

			title = "New title";
			act(() =>
				streams.emit("g1", {
					type: "finished",
					finishReason: "stop",
					usage: null,
					content: null,
				}),
			);
			expect(
				await screen.findByRole("link", { name: /New title/ }),
			).toBeInTheDocument();
		});

		it("shows a toast when the title generation fails", async () => {
			const now = Date.now();
			let title = "Old title";
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [conversation.summary("a", { title, updatedAt: now })],
						nextCursor: null,
					}),
				],
				[
					"POST",
					/^\/api\/conversations\/a\/title-generations$/,
					() => new Reply(202, titleGeneration("g1", "a")),
				],
			]);
			await renderApp("/settings/providers");
			const { user, item } = await openMenu("Old title");
			await user.click(item);
			await waitFor(() => expect(streams.has("g1")).toBe(true));
			// Renamed elsewhere.
			title = "Renamed";
			appEvents().onEvent({ type: "conversation", id: "a", detail: true });
			await screen.findByRole("link", { name: "Renamed" });
			act(() =>
				streams.emit("g1", {
					type: "error",
					error: { code: "authentication_failed", message: "Invalid API key" },
					content: null,
				}),
			);
			await waitFor(() =>
				expect(shownToasts()).toEqual([
					['Could not regenerate the title of "Old title"', "Invalid API key"],
				]),
			);
		});

		it("disables the item while the title generation runs", async () => {
			const now = Date.now();
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [
							conversation.summary("a", { title: "First", updatedAt: now }),
							conversation.summary("b", { title: "Second", updatedAt: now }),
						],
						nextCursor: null,
					}),
				],
				[
					"POST",
					/^\/api\/conversations\/a\/title-generations$/,
					() => new Reply(202, titleGeneration("g1", "a")),
				],
			]);
			await renderApp("/settings/providers");
			const first = await openMenu("First");
			expect(first.item).not.toHaveAttribute("aria-disabled");
			await first.user.click(first.item);
			await waitFor(() => expect(streams.has("g1")).toBe(true));

			const running = await openMenu("First");
			expect(running.item).toHaveAttribute("aria-disabled", "true");
			await running.user.keyboard("{Escape}");
			const other = await openMenu("Second");
			expect(other.item).not.toHaveAttribute("aria-disabled");
			await other.user.keyboard("{Escape}");

			const toastError = vi.spyOn(toast, "error");
			act(() => streams.emit("g1", { type: "aborted", content: null }));
			expect(toastError).not.toHaveBeenCalled();
			const ended = await openMenu("First");
			expect(ended.item).not.toHaveAttribute("aria-disabled");
		});
	});

	describe("projects", () => {
		const projects = [
			project("pr1", { name: "Research" }),
			project("pr2", { name: "Writing" }),
			project("pr3", { name: "Travel" }),
		];

		function routes(now: number) {
			return [
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [
							conversation.summary("a", {
								title: "Inside",
								updatedAt: now,
								projectId: "pr1",
							}),
							conversation.summary("b", { title: "Outside", updatedAt: now }),
						],
						nextCursor: null,
					}),
				],
				["GET", /^\/api\/projects$/, () => ({ items: projects })],
				[
					"PATCH",
					/^\/api\/conversations\/([^/]+)$/,
					({ params }: ApiRequest) =>
						conversation.withoutMessages(params[0] ?? "", {
							title: "Moved",
							updatedAt: now,
						}),
				],
			] satisfies Parameters<typeof mockApi>[0];
		}

		async function openMenu(title: string) {
			const user = userEvent.setup();
			await user.click(
				await screen.findByRole("button", { name: `Actions for ${title}` }),
			);
			return user;
		}

		it("labels the conversations in a project with its name", async () => {
			mockApi(routes(Date.now()));
			await renderApp("/settings/providers");
			const list = screen.getByRole("region", { name: "Conversations" });
			expect(
				await within(list).findByRole("link", {
					name: "Inside in project Research",
				}),
			).toBeInTheDocument();
			expect(
				within(list).getByRole("link", { name: "Outside" }),
			).toBeInTheDocument();
		});

		it("marks only the item that deletes as destructive", async () => {
			mockApi(routes(Date.now()));
			await renderApp("/settings/providers");
			await openMenu("Inside");
			expect(await menuItemVariants()).toEqual([
				["Rename…", "default"],
				["Regenerate title", "default"],
				["Move to project…", "default"],
				["Remove from project", "default"],
				["Delete", "destructive"],
			]);
		});

		it("moves a conversation to a project chosen in the dialog", async () => {
			const api = mockApi(routes(Date.now()));
			await renderApp("/settings/providers");
			const user = await openMenu("Inside");
			expect(
				screen.queryByRole("menuitem", { name: "Remove from project" }),
			).toBeInTheDocument();
			await user.click(
				screen.getByRole("menuitem", { name: "Move to project…" }),
			);
			const dialog = within(
				await screen.findByRole("dialog", { name: "Move to project" }),
			);
			const options = () =>
				dialog.queryAllByRole("option").map((o) => o.textContent);
			// Not the project it is in.
			expect(options()).toEqual(["Writing", "Travel"]);
			await user.type(
				dialog.getByRole("combobox", { name: "Search projects" }),
				"tra",
			);
			expect(options()).toEqual(["Travel"]);
			await user.type(
				dialog.getByRole("combobox", { name: "Search projects" }),
				"x",
			);
			expect(options()).toEqual([]);
			expect(dialog.getByText("No projects found.")).toBeInTheDocument();
			await user.keyboard("{Backspace}");
			await user.click(dialog.getByRole("option", { name: "Travel" }));

			await waitFor(() =>
				expect(
					api.requests.filter((r) => r.method === "PATCH").map((r) => r.path),
				).toEqual(["/api/conversations/a"]),
			);
			expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
				projectId: "pr3",
			});
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		});

		it("moves a conversation out of its project", async () => {
			const api = mockApi(routes(Date.now()));
			await renderApp("/settings/providers");
			const outside = await openMenu("Outside");
			expect(
				screen.queryByRole("menuitem", { name: "Remove from project" }),
			).not.toBeInTheDocument();
			await outside.keyboard("{Escape}");

			const user = await openMenu("Inside");
			await user.click(
				screen.getByRole("menuitem", { name: "Remove from project" }),
			);
			await waitFor(() =>
				expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
					projectId: null,
				}),
			);
			expect(api.requests.find((r) => r.method === "PATCH")?.path).toBe(
				"/api/conversations/a",
			);
		});

		describe("a dialog open while its conversation goes away", () => {
			// One conversation, which `setItems` replaces, as another tab would. It
			// can no longer be changed.
			async function openDialog(item: string, dialogName: string) {
				let items = [conversation.summary("a", { title: "Only" })];
				mockApi([
					[
						"GET",
						/^\/api\/conversations$/,
						() => ({ items, nextCursor: null }),
					],
					["GET", /^\/api\/projects$/, () => ({ items: projects })],
					[
						"PATCH",
						/^\/api\/conversations\/a$/,
						() =>
							new Reply(404, {
								error: { code: "not_found", message: "No such conversation" },
							}),
					],
				]);
				await renderApp("/settings/providers");
				const user = await openMenu("Only");
				await user.click(screen.getByRole("menuitem", { name: item }));
				const dialog = await screen.findByRole("dialog", { name: dialogName });
				const setItems = (next: typeof items) => {
					items = next;
					appEvents().onEvent({ type: "conversation", id: "a", detail: true });
				};
				setItems([]);
				expect(
					await screen.findByText("No conversations yet"),
				).toBeInTheDocument();
				expect(dialog).toBeInTheDocument();
				return { user, dialog, setItems };
			}

			async function expectError(dialog: HTMLElement) {
				await expectSubmitError(within(dialog), "No such conversation");
				// Not also in a toast.
				expect(screen.getAllByText("No such conversation")).toHaveLength(1);
			}

			it.each([
				["Rename…", "Rename conversation"],
				["Move to project…", "Move to project"],
			])("keeps it until closed, and closed then: %s", async (item, name) => {
				const { user, setItems } = await openDialog(item, name);
				await user.keyboard("{Escape}");
				expect(screen.queryByRole("dialog")).toBeNull();
				setItems([conversation.summary("b", { title: "Next" })]);
				expect(
					await screen.findByRole("link", { name: "Next" }),
				).toBeInTheDocument();
				expect(screen.queryByRole("dialog")).toBeNull();
			});

			it("shows the server's error when renaming", async () => {
				const { user, dialog } = await openDialog(
					"Rename…",
					"Rename conversation",
				);
				await user.type(within(dialog).getByRole("textbox"), "x{Enter}");
				await expectError(dialog);
			});

			it("shows the server's error when moving", async () => {
				const { user, dialog } = await openDialog(
					"Move to project…",
					"Move to project",
				);
				await user.click(
					within(dialog).getByRole("option", { name: "Travel" }),
				);
				await expectError(dialog);
				expect(
					within(dialog).getByRole("option", { name: "Travel" }),
				).not.toHaveAttribute("aria-disabled", "true");
			});
		});

		it.each([
			{
				item: "Rename…",
				change: async (user: UserEvent, dialog: HTMLElement) => {
					await user.type(within(dialog).getByRole("textbox"), "x{Enter}");
				},
				changed: { title: "Firstx" },
				link: "Firstx",
			},
			{
				item: "Move to project…",
				change: async (user: UserEvent, dialog: HTMLElement) => {
					await user.click(
						within(dialog).getByRole("option", { name: "Travel" }),
					);
				},
				changed: { projectId: "pr3" },
				link: "First in project Travel",
			},
		])(
			"leaves a dialog opened for another conversation meanwhile: $item",
			async ({ item, change, changed, link }) => {
				const held = deferred();
				let first = conversation.summary("a", { title: "First" });
				const second = conversation.summary("b", { title: "Second" });
				mockApi([
					[
						"GET",
						/^\/api\/conversations$/,
						() => ({ items: [first, second], nextCursor: null }),
					],
					["GET", /^\/api\/projects$/, () => ({ items: projects })],
					[
						"PATCH",
						/^\/api\/conversations\/a$/,
						async () => {
							await held.promise;
							first = { ...first, ...changed };
							return conversation.withoutMessages("a", changed);
						},
					],
				]);
				await renderApp("/settings/providers");
				const user = await openMenu("First");
				await user.click(screen.getByRole("menuitem", { name: item }));
				await change(user, await screen.findByRole("dialog"));
				await user.keyboard("{Escape}");
				expect(screen.queryByRole("dialog")).toBeNull();

				await openMenu("Second");
				await user.click(screen.getByRole("menuitem", { name: item }));
				const next = await screen.findByRole("dialog");
				held.resolve();
				expect(
					// Behind the dialog.
					await screen.findByRole("link", { name: link, hidden: true }),
				).toBeInTheDocument();
				expect(next).toBeInTheDocument();
			},
		);

		it.each([
			{
				operation: "renaming",
				title: "First",
				item: "Rename…",
				change: async (user: UserEvent, dialog: HTMLElement) => {
					await user.type(within(dialog).getByRole("textbox"), "x{Enter}");
				},
				field: "textbox",
				typed: "Second draft",
				told: 'Could not rename the conversation "First"',
			},
			{
				operation: "moving",
				title: null,
				item: "Move to project…",
				change: async (user: UserEvent, dialog: HTMLElement) => {
					await user.click(
						within(dialog).getByRole("option", { name: "Travel" }),
					);
				},
				field: "combobox",
				typed: " draft",
				told: 'Could not move the conversation "New conversation"',
			},
		])(
			"tells of a failure of $operation after the dialog was closed, leaving the next one",
			async ({ title, item, change, field, typed, told }) => {
				const held = deferred();
				mockApi([
					[
						"GET",
						/^\/api\/conversations$/,
						() => ({
							items: [
								conversation.summary("a", { title }),
								conversation.summary("b", { title: "Second" }),
							],
							nextCursor: null,
						}),
					],
					["GET", /^\/api\/projects$/, () => ({ items: projects })],
					[
						"PATCH",
						/^\/api\/conversations\/a$/,
						async () => {
							await held.promise;
							return new Reply(500, {
								error: { code: "internal", message: "Disk full" },
							});
						},
					],
				]);
				await renderApp("/settings/providers");
				const user = await openMenu(title ?? "New conversation");
				await user.click(screen.getByRole("menuitem", { name: item }));
				await change(user, await screen.findByRole("dialog"));
				await user.keyboard("{Escape}");
				expect(screen.queryByRole("dialog")).toBeNull();

				await openMenu("Second");
				await user.click(screen.getByRole("menuitem", { name: item }));
				const next = await screen.findByRole("dialog");
				const input = within(next).getByRole(field);
				await user.type(input, " draft");
				held.resolve();
				await waitFor(() =>
					expect(shownToasts()).toEqual([[told, "Disk full"]]),
				);
				expect(next).toBeInTheDocument();
				expect(within(next).queryByRole("alert")).toBeNull();
				expect(input).toHaveValue(typed);
			},
		);

		describe("rename", () => {
			async function openRename(title: string) {
				const user = await openMenu(title);
				await user.click(screen.getByRole("menuitem", { name: "Rename…" }));
				const dialog = await screen.findByRole("dialog", {
					name: "Rename conversation",
				});
				return { user, dialog: within(dialog) };
			}

			it("opens with the current title", async () => {
				mockApi(routes(Date.now()));
				await renderApp("/settings/providers");
				const { dialog } = await openRename("Inside");
				expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
					"Inside",
				);
			});

			it("saves the trimmed title and closes", async () => {
				const api = mockApi(routes(Date.now()));
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("Inside");
				const input = dialog.getByRole("textbox", { name: "Title" });
				await user.clear(input);
				await user.type(input, "  New name  {Enter}");
				await waitFor(() =>
					expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
						title: "New name",
					}),
				);
				expect(api.requests.find((r) => r.method === "PATCH")?.path).toBe(
					"/api/conversations/a",
				);
				expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
			});

			it("keeps the dialog open with the typed title when saving fails", async () => {
				const api = mockApi([
					[
						"PATCH",
						/^\/api\/conversations\/([^/]+)$/,
						() =>
							new Reply(500, {
								error: { code: "internal_error", message: "boom" },
							}),
					],
					...routes(Date.now()).filter((r) => r[0] !== "PATCH"),
				]);
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("Inside");
				const input = dialog.getByRole("textbox", { name: "Title" });
				await user.clear(input);
				await user.type(input, "Kept{Enter}");
				await waitFor(() =>
					expect(api.requests.some((r) => r.method === "PATCH")).toBe(true),
				);
				await waitFor(() =>
					expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled(),
				);
				expect(screen.getByRole("dialog")).toBeInTheDocument();
				expect(input).toHaveValue("Kept");
			});

			it("asks for a title only once saving without one is tried", async () => {
				const api = mockApi(routes(Date.now()));
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("Inside");
				const save = dialog.getByRole("button", { name: "Save" });
				const input = dialog.getByRole("textbox", { name: "Title" });
				const patches = () => api.requests.filter((r) => r.method === "PATCH");
				await user.clear(input);
				await user.type(input, "   ");
				expect(dialog.queryByText("Required")).toBeNull();
				expect(save).toBeEnabled();
				await user.click(save);
				expect(input).toHaveAccessibleDescription("Required");
				expect(save).toBeEnabled();
				expect(patches()).toEqual([]);

				await user.type(input, "New name");
				expect(dialog.queryByText("Required")).toBeNull();
				await user.click(save);
				await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
				expect(patches().map((r) => r.body)).toEqual([{ title: "New name" }]);
			});

			it("disables Save for an untitled conversation left without a title", async () => {
				mockApi([
					[
						"GET",
						/^\/api\/conversations$/,
						() => ({
							items: [conversation.summary("a", { title: null })],
							nextCursor: null,
						}),
					],
				]);
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("New conversation");
				const save = dialog.getByRole("button", { name: "Save" });
				expect(save).toBeDisabled();
				await user.type(dialog.getByRole("textbox", { name: "Title" }), " ");
				expect(save).toBeDisabled();
			});

			it("disables Save for an unchanged title", async () => {
				mockApi(routes(Date.now()));
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("Inside");
				const save = dialog.getByRole("button", { name: "Save" });
				expect(save).toBeDisabled();
				const input = dialog.getByRole("textbox", { name: "Title" });
				await user.clear(input);
				await user.type(input, " Inside ");
				expect(save).toBeDisabled();
				await user.type(input, "x");
				expect(save).toBeEnabled();
			});
		});
	});
});
