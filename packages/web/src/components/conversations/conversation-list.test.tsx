import type { GenerationEventData } from "@caw/core/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../../lib/api-types.ts";
import { REFRESH_DELAY_MS } from "../../lib/app-event-refresh.ts";
import type { GenerationStreamHandlers } from "../../lib/generation-stream.ts";
import {
	type ApiRequest,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

const streams = vi.hoisted(() => ({
	handlers: new Map<string, GenerationStreamHandlers>(),
}));

vi.mock("../../lib/generation-stream.ts", () => ({
	subscribeGeneration: (id: string, handlers: GenerationStreamHandlers) => {
		streams.handlers.set(id, handlers);
		return () => streams.handlers.delete(id);
	},
}));

// Sends a terminal event, which ends the stream.
function end(generationId: string, event: GenerationEventData) {
	const handlers = streams.handlers.get(generationId);
	if (handlers === undefined) {
		throw new Error(`not subscribed: ${generationId}`);
	}
	act(() => {
		handlers.onEvent({ ...event, seq: 1 });
		handlers.onEnd("terminal");
	});
}

function titleGeneration(id: string, conversationId: string) {
	return {
		id,
		conversationId,
		purpose: "title",
		presetId: null,
		provider: "mock",
		model: "model-1",
		settings: { provider: "mock", model: "model-1" },
		providerSnapshot: { type: "openai-compatible" },
		inputMessageIds: [],
		status: "running",
		usage: null,
		finishReason: null,
		error: null,
		startedAt: 1,
		finishedAt: null,
		messageId: null,
		output: null,
		llmCalls: [],
		toolRuns: [],
	};
}

const DAY = 24 * 60 * 60 * 1000;

function summary(
	id: string,
	title: string | null,
	updatedAt: number,
	status: Pick<ConversationSummary, "running" | "unseenResult"> = {
		running: false,
		unseenResult: null,
	},
): ConversationSummary {
	return {
		id,
		title,
		createdAt: updatedAt,
		updatedAt,
		deletedAt: null,
		projectId: null,
		source: null,
		...status,
	};
}

describe("ConversationList", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("marks running replies and unseen results", async () => {
		const now = Date.now();
		mockApi([
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [
						summary("a", "Busy", now, { running: true, unseenResult: "error" }),
						summary("b", "Answered", now, {
							running: false,
							unseenResult: "complete",
						}),
						summary("c", "Failed", now, {
							running: false,
							unseenResult: "error",
						}),
						summary("d", "Quiet", now),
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
						summary("c1", "Open", now, {
							running: false,
							unseenResult: "complete",
						}),
						summary("c2", "Busy", now, { running: true, unseenResult: null }),
					],
					nextCursor: null,
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/(c1|c2)$/,
				({ params }) => ({
					...summary(params[0] ?? "", params[0] ?? "", now),
					activeLeafId: null,
					defaultSettings: null,
					messages: [],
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
					items: [summary("a", "Chat", now, status)],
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
									items: [summary("b", "Second", now - 1000)],
									nextCursor: null,
								}
							: {
									items: [summary("a", "Busy", now, status)],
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
						? { items: [summary("b", "Second", now - 1000)], nextCursor: null }
						: { items: [summary("a", "First", now)], nextCursor: "next" },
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
									items: [summary("b", "Second", now - 1000)],
									nextCursor: null,
								}
							: { items: [summary("a", "First", now)], nextCursor: "next" };
					},
				],
			]);
		}

		it("shows only the error when the first load fails", async () => {
			failingApi(new Set([""]));
			await renderApp("/settings/general");
			expect(
				await screen.findByText("Failed to load conversations: Broken"),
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
				await screen.findByText("Failed to load conversations: Broken"),
			).toBeInTheDocument();
			expect(screen.getByRole("link", { name: "First" })).toBeInTheDocument();

			failing.clear();
			appEvents().onEvent({ type: "conversation", id: "a", detail: false });
			await waitFor(() =>
				expect(screen.queryByText(/Failed to load/)).toBeNull(),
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
				await screen.findByText("Failed to load conversations: Broken"),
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
			expect(screen.queryByText(/Failed to load/)).toBeNull();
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

	describe("Regenerate title", () => {
		afterEach(() => {
			streams.handlers.clear();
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
					() => ({ items: [summary("a", title, now)], nextCursor: null }),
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
			await waitFor(() => expect(streams.handlers.has("g1")).toBe(true));
			expect(
				api.requests
					.filter((r) => r.method !== "GET")
					.map((r) => `${r.method} ${r.path}`),
			).toEqual(["POST /api/conversations/a/title-generations"]);

			title = "New title";
			end("g1", {
				type: "finished",
				finishReason: "stop",
				usage: null,
				content: null,
			});
			expect(
				await screen.findByRole("link", { name: /New title/ }),
			).toBeInTheDocument();
		});

		it("shows a toast when the title generation fails", async () => {
			const now = Date.now();
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({ items: [summary("a", "Old title", now)], nextCursor: null }),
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
			await waitFor(() => expect(streams.handlers.has("g1")).toBe(true));
			end("g1", {
				type: "error",
				error: { code: "authentication_failed", message: "Invalid API key" },
				content: null,
			});
			expect(
				await screen.findByText(
					"Failed to regenerate the title: Invalid API key",
				),
			).toBeInTheDocument();
		});

		it("disables the item while the title generation runs", async () => {
			const now = Date.now();
			mockApi([
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [summary("a", "First", now), summary("b", "Second", now)],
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
			await waitFor(() => expect(streams.handlers.has("g1")).toBe(true));

			const running = await openMenu("First");
			expect(running.item).toHaveAttribute("aria-disabled", "true");
			await running.user.keyboard("{Escape}");
			const other = await openMenu("Second");
			expect(other.item).not.toHaveAttribute("aria-disabled");
			await other.user.keyboard("{Escape}");

			const toastError = vi.spyOn(toast, "error");
			end("g1", { type: "aborted", content: null });
			expect(toastError).not.toHaveBeenCalled();
			const ended = await openMenu("First");
			expect(ended.item).not.toHaveAttribute("aria-disabled");
		});
	});

	describe("projects", () => {
		function project(id: string, name: string) {
			return {
				id,
				name,
				presetId: null,
				instructions: null,
				createdAt: 1,
				updatedAt: 1,
				lastActivityAt: 1,
				deletedAt: null,
				documentCount: 0,
				conversationCount: 0,
			};
		}

		const projects = [
			project("pr1", "Research"),
			project("pr2", "Writing"),
			project("pr3", "Travel"),
		];

		function routes(now: number) {
			return [
				[
					"GET",
					/^\/api\/conversations$/,
					() => ({
						items: [
							{ ...summary("a", "Inside", now), projectId: "pr1" },
							summary("b", "Outside", now),
						],
						nextCursor: null,
					}),
				],
				["GET", /^\/api\/projects$/, () => ({ items: projects })],
				[
					"PATCH",
					/^\/api\/conversations\/([^/]+)$/,
					({ params }: ApiRequest) => ({
						...summary(params[0] ?? "", "Moved", now),
						activeLeafId: null,
						defaultSettings: null,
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

			it("disables Save for blank or unchanged titles", async () => {
				mockApi(routes(Date.now()));
				await renderApp("/settings/providers");
				const { user, dialog } = await openRename("Inside");
				const save = dialog.getByRole("button", { name: "Save" });
				expect(save).toBeDisabled();
				const input = dialog.getByRole("textbox", { name: "Title" });
				await user.clear(input);
				await user.type(input, "   ");
				expect(save).toBeDisabled();
				await user.clear(input);
				await user.type(input, " Inside ");
				expect(save).toBeDisabled();
				await user.type(input, "x");
				expect(save).toBeEnabled();
			});
		});
	});
});
