import type { GenerationEventData } from "@caw/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../api/queries.ts";
import type { ContentPart, ConversationDetail } from "../../api/types.ts";
import { formatDateTime } from "../../lib/format.ts";
import { conversation, message, project } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import {
	type ApiRoute,
	answerUnsaved,
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

const tree = vi.hoisted(() => ({ focusIds: [] as (string | undefined)[] }));

vi.mock("./conversation-tree.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("./conversation-tree.ts")>();
	return {
		...actual,
		visiblePath: ((messages, activeLeafId, focusId) => {
			tree.focusIds.push(focusId);
			return actual.visiblePath(messages, activeLeafId, focusId);
		}) satisfies typeof actual.visiblePath,
	};
});

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

function detailRoute(get: () => ConversationDetail): ApiRoute {
	return ["GET", /^\/api\/conversations\/c1$/, get];
}

function dateTime(article: HTMLElement) {
	return within(article).getByRole("time");
}

const contentStart: GenerationEventData[] = [
	{
		type: "started",
		generationId: "g",
		conversationId: "c1",
		purpose: "reply",
		messageId: "m",
	},
	{ type: "part-start", index: 0, partType: "text" },
];

describe("ConversationPage", () => {
	beforeEach(() => {
		streams.reset();
		tree.focusIds = [];
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("shows the active path with model, tokens and collapsed reasoning", async () => {
		const messages = [
			message.user("u1", { text: "Question", createdAt: 1 }),
			message.reply("a1", {
				parentId: "u1",
				content: [
					{ type: "reasoning", text: "Hidden *thoughts*" },
					{ type: "text", text: "**Answer**" },
				],
				createdAt: 2,
				generation: { model: "model-x", usage: { totalTokens: 1234 } },
			}),
			message.reply("a1b", { parentId: "u1", text: "Reply a1b", createdAt: 3 }),
		];
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					title: "Chat",
					activeLeafId: "a1",
					messages,
				}),
			),
		]);
		await renderApp("/c/c1");

		expect(
			await screen.findByRole("heading", { name: "Chat" }),
		).toBeInTheDocument();
		expect(screen.getByText("Question")).toBeInTheDocument();
		const reply = screen.getByRole("article", { name: "Assistant message" });
		// Reply text is wrapped in spans that carry its source range.
		expect(
			within(reply).getByText("Answer").closest("strong"),
		).toBeInTheDocument();
		expect(dateTime(reply).parentElement?.textContent).toBe(
			`model-x · 1.2k tok · ${formatDateTime(2)}`,
		);
		const reasoning = within(reply).getByRole("button", { name: "Reasoning" });
		expect(reasoning).toHaveAttribute("aria-expanded", "false");
		expect(within(reply).queryByText("thoughts")).toBeNull();
		expect(screen.queryByText("Reply a1b")).toBeNull();
		// Reasoning is rendered as Markdown too.
		await userEvent.click(reasoning);
		expect(within(reply).getByText("thoughts").tagName).toBe("EM");
	});

	it("shows the date and time of every message", async () => {
		const at = (hour: number) => Date.UTC(2026, 10, 3, hour, 4);
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { createdAt: at(1) }),
						message.reply("a1", {
							parentId: "u1",
							createdAt: at(2),
							generation: null,
						}),
						message.user("u2", { parentId: "a1", createdAt: at(3) }),
						message.reply("a2", {
							parentId: "u2",
							createdAt: at(4),
							generation: { model: "model-x", status: "running" },
						}),
					],
				}),
			),
		]);
		await renderApp("/c/c1");

		const articles = await screen.findAllByRole("article");
		expect(articles.map((a) => dateTime(a).textContent)).toEqual(
			[1, 2, 3, 4].map((hour) => formatDateTime(at(hour))),
		);
		expect(articles.map((a) => dateTime(a).getAttribute("datetime"))).toEqual(
			[1, 2, 3, 4].map((hour) => `2026-11-03T0${hour}:04:00.000Z`),
		);
		// A reply added by hand has nothing else to tell.
		expect(articles.map((a) => dateTime(a).parentElement?.textContent)).toEqual(
			[
				formatDateTime(at(1)),
				formatDateTime(at(2)),
				formatDateTime(at(3)),
				`model-x · ${formatDateTime(at(4))}`,
			],
		);
	});

	it("shows the imported model of a reply without a generation", async () => {
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", {
							parentId: "u1",
							generation: null,
							importedModel: "gpt-4o",
						}),
						message.user("u2", { parentId: "a1", text: "Follow-up" }),
						message.reply("a2", { parentId: "u2", generation: null }),
					],
				}),
			),
		]);
		await renderApp("/c/c1");

		const [imported, added] = await screen.findAllByRole("article", {
			name: "Assistant message",
		});
		if (imported === undefined || added === undefined) {
			throw new Error("missing replies");
		}
		expect(within(imported).getByText(/^gpt-4o · imported ·/)).toContainElement(
			dateTime(imported),
		);
		expect(within(added).queryByText(/imported/)).toBeNull();
		expect(within(added).queryByText(/model-x/)).toBeNull();
	});

	it("shows the conversation's title in the browser tab and follows it", async () => {
		let detail = conversation.detail("c1", {
			title: null,
			messages: [message.user("u1", { text: "Question" })],
		});
		mockApi([detailRoute(() => detail)]);
		const { queryClient } = await renderApp("/c/c1");
		expect(
			await screen.findByRole("heading", { name: "New conversation" }),
		).toBeInTheDocument();
		expect(document.title).toBe("New conversation - Chat AI Workbench");

		detail = { ...detail, title: "Generated title" };
		await act(() =>
			queryClient.invalidateQueries({
				queryKey: queryKeys.conversation("c1"),
			}),
		);
		expect(
			await screen.findByRole("heading", { name: "Generated title" }),
		).toBeInTheDocument();
		expect(document.title).toBe("Generated title - Chat AI Workbench");
	});

	it("links to the conversation's project before its title", async () => {
		let detail = conversation.detail("c1", {
			title: "Chat",
			projectId: "pr1",
			messages: [message.user("u1", { text: "Question" })],
		});
		mockApi([
			detailRoute(() => detail),
			[
				"GET",
				/^\/api\/projects\/pr1$/,
				() => project("pr1", { name: "Research" }),
			],
		]);
		const { queryClient } = await renderApp("/c/c1");
		const header = within(
			(await screen.findByRole("heading", { name: "Chat" })).closest(
				"header",
			) ?? document.body,
		);
		expect(
			await header.findByRole("link", { name: "Research" }),
		).toHaveAttribute("href", "/p/pr1");

		detail = { ...detail, projectId: null };
		await act(() =>
			queryClient.invalidateQueries({
				queryKey: queryKeys.conversation("c1"),
			}),
		);
		await waitFor(() =>
			expect(
				header.queryByRole("link", { name: "Research" }),
			).not.toBeInTheDocument(),
		);
	});

	it.each([
		{ service: "chatgpt", id: "67a1-b2c3", from: "ChatGPT" },
		{ service: "other-chat", id: "42", from: "other-chat" },
	])(
		"shows that the conversation was imported from $from",
		async ({ service, id, from }) => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						title: "Chat",
						source: { service, id, updatedAt: 1 },
					}),
				),
			]);
			await renderApp("/c/c1");
			const header = (
				await screen.findByRole("heading", { name: "Chat" })
			).closest("header");
			const text = `Imported from ${from} · ${id}`;
			const line = screen.getByTitle(text);
			expect(header).toContainElement(line);
			expect(line).toHaveTextContent(text);
		},
	);

	it("shows no source of a conversation made here", async () => {
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", { title: "Chat", source: null }),
			),
		]);
		await renderApp("/c/c1");
		expect(
			await screen.findByRole("heading", { name: "Chat" }),
		).toBeInTheDocument();
		expect(screen.queryByText(/Imported from/)).toBeNull();
	});

	it("titles the browser tab like the page while loading and on errors", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		mockApi([
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				async () => {
					await held;
					return new Reply(404, {
						error: { code: "not_found", message: "No conversation" },
					});
				},
			],
		]);
		await renderApp("/c/c1");
		expect(
			await screen.findByRole("heading", { name: "Loading…" }),
		).toBeInTheDocument();
		expect(document.title).toBe("Loading… - Chat AI Workbench");

		release();
		expect(
			await screen.findByText("This conversation does not exist."),
		).toBeInTheDocument();
		expect(document.title).toBe("Conversation - Chat AI Workbench");
	});

	it("keeps only the reply toolbar above the composer", async () => {
		const observers: FakeObserver[] = [];
		const observed: Element[] = [];
		class FakeObserver {
			readonly callback: ResizeObserverCallback;
			constructor(callback: ResizeObserverCallback) {
				this.callback = callback;
				observers.push(this);
			}
			observe(target: Element) {
				observed.push(target);
			}
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", FakeObserver);
		const resize = (blockSize: number) => {
			const [target] = observed;
			if (target === undefined) throw new Error("nothing observed");
			const entry = {
				target,
				borderBoxSize: [{ blockSize, inlineSize: 0 }],
				contentBoxSize: [],
				devicePixelContentBoxSize: [],
				contentRect: target.getBoundingClientRect(),
			};
			for (const observer of observers) {
				act(() => observer.callback([entry], observer));
			}
		};
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", {
							parentId: "u1",
							generation: { model: "model-x", usage: { totalTokens: 1234 } },
						}),
					],
				}),
			),
		]);
		await renderApp("/c/c1");

		const reply = await screen.findByRole("article", {
			name: "Assistant message",
		});
		const row = within(reply).getByText(/^model-x · 1.2k tok/).parentElement;
		expect(row).toHaveClass("sticky-above-composer");
		const question = screen.getByRole("article", { name: "User message" });
		expect(question.querySelector(".sticky-above-composer")).toBeNull();

		const textbox = screen.getByRole("textbox");
		const composer = observed.find((element) => element.contains(textbox));
		const page = composer?.parentElement;
		expect(page).toContainElement(reply);
		resize(96);
		expect(page?.style.getPropertyValue("--composer-height")).toBe("96px");
		resize(140);
		expect(page?.style.getPropertyValue("--composer-height")).toBe("140px");
	});

	it("shows the branch selected with ?m=", async () => {
		const messages = [
			message.user("u1", { text: "Question", createdAt: 1 }),
			message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 2 }),
			message.reply("a1b", { parentId: "u1", text: "Reply a1b", createdAt: 3 }),
		];
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", { activeLeafId: "a1b", messages }),
			),
		]);
		await renderApp("/c/c1?m=a1");
		expect(await screen.findByText("Reply a1")).toBeInTheDocument();
		expect(screen.queryByText("Reply a1b")).toBeNull();
		expect(tree.focusIds.at(-1)).toBe("a1");
	});

	it.each([
		["an empty ?m=", "?m="],
		["a non-string ?m=", `?m=${encodeURIComponent('{"a":1}')}`],
	])("ignores %s", async (_, search) => {
		const messages = [
			message.user("u1", { text: "Question", createdAt: 1 }),
			message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 2 }),
			message.reply("a1b", { parentId: "u1", text: "Reply a1b", createdAt: 3 }),
		];
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", { activeLeafId: "a1", messages }),
			),
		]);
		await renderApp(`/c/c1${search}`);
		expect(await screen.findByText("Reply a1")).toBeInTheDocument();
		expect(screen.queryByText("Reply a1b")).toBeNull();
		expect(tree.focusIds.length).toBeGreaterThan(0);
		expect(new Set(tree.focusIds)).toEqual(new Set([undefined]));
	});

	it("sends with the leaf as parent, streams the reply and stops it", async () => {
		let detail = conversation.detail("c1", {
			messages: [
				message.user("u1", { text: "Question" }),
				message.reply("a1", { parentId: "u1" }),
			],
		});
		const created = [
			message.user("u2", { parentId: "a1", text: "Follow-up" }),
			message.reply("a2", {
				parentId: "u2",
				generation: { status: "running" },
			}),
		];
		const api = mockApi([
			detailRoute(() => detail),
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => ({
					messages: created,
					generation: { id: "g-a2", messageId: "a2" },
				}),
			],
			[
				"POST",
				/^\/api\/generations\/g-a2\/abort$/,
				() => {
					streams.emit("g-a2", {
						type: "aborted",
						content: [{ type: "text", text: "Partial" }],
					});
					detail = conversation.detail("c1", {
						messages: [
							...detail.messages,
							message.user("u2", { parentId: "a1", text: "Follow-up" }),
							message.reply("a2", {
								parentId: "u2",
								text: "Partial",
								generation: { status: "aborted" },
							}),
						],
					});
					return new Reply(200, { id: "g-a2", status: "aborted" });
				},
			],
		]);
		await renderApp("/c/c1");
		const user_ = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await user_.type(textbox, "Follow-up");
		await user_.keyboard("{Meta>}{Enter}{/Meta}");

		await waitFor(() => expect(streams.has("g-a2")).toBe(true));
		const post = api.requests.find((r) => r.method === "POST");
		expect(post?.body).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Follow-up" }] },
			generate: {},
		});
		expect(textbox).toHaveValue("");
		expect(screen.getByText("Follow-up")).toBeInTheDocument();

		streams.emit("g-a2", ...contentStart, {
			type: "delta",
			index: 0,
			text: "Part",
		});
		expect(await screen.findByText("Part")).toBeInTheDocument();
		expect(screen.getByText("Generating…")).toBeInTheDocument();

		await user_.click(screen.getByRole("button", { name: "Stop" }));
		expect(await screen.findByText("Aborted")).toBeInTheDocument();
		expect(screen.getByText("Partial")).toBeInTheDocument();
		expect(
			await screen.findByRole("button", { name: "Send" }),
		).toBeInTheDocument();
		expect(
			api.requests.some(
				(r) => r.method === "POST" && r.path === "/api/generations/g-a2/abort",
			),
		).toBe(true);
	});

	it("resumes a streaming reply when reopened and refetches when it ends", async () => {
		let detail = conversation.detail("c1", {
			messages: [
				message.user("u1", { text: "Question" }),
				message.reply("a1", {
					parentId: "u1",
					text: "Saved part",
					generation: { status: "running" },
				}),
			],
		});
		const api = mockApi([detailRoute(() => detail)]);
		await renderApp("/c/c1");
		expect(await screen.findByText("Saved part")).toBeInTheDocument();
		await waitFor(() => expect(streams.has("g-a1")).toBe(true));
		expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();

		streams.emit("g-a1", ...contentStart, {
			type: "delta",
			index: 0,
			text: "Saved part and more",
		});
		expect(await screen.findByText("Saved part and more")).toBeInTheDocument();

		const before = api.requests.filter(
			(r) => r.path === "/api/conversations/c1",
		).length;
		detail = conversation.detail("c1", {
			messages: [
				message.user("u1", { text: "Question" }),
				message.reply("a1", { parentId: "u1", text: "Saved part and more!" }),
			],
		});
		streams.emit("g-a1", {
			type: "finished",
			finishReason: "stop",
			usage: { totalTokens: 10 },
			content: [{ type: "text", text: "Saved part and more!" }],
		});
		expect(await screen.findByText("Saved part and more!")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				api.requests.filter((r) => r.path === "/api/conversations/c1").length,
			).toBeGreaterThan(before),
		);
		expect(
			await screen.findByRole("button", { name: "Send" }),
		).toBeInTheDocument();
	});

	it("shows the title that a title generation set after the reply", async () => {
		let detail = conversation.detail("c1", {
			title: null,
			messages: [
				message.user("u1", { text: "Question" }),
				message.reply("a1", {
					parentId: "u1",
					generation: { status: "running" },
				}),
			],
		});
		mockApi([detailRoute(() => detail)]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.has("g-a1")).toBe(true));

		detail = conversation.detail("c1", {
			title: null,
			messages: [
				message.user("u1", { text: "Question" }),
				message.reply("a1", { parentId: "u1", text: "Reply a1" }),
			],
		});
		streams.emit("g-a1", {
			type: "finished",
			finishReason: "stop",
			usage: null,
			content: [{ type: "text", text: "Reply a1" }],
		});
		expect(await screen.findByText("Reply a1")).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { name: "New conversation" }),
		).toBeInTheDocument();

		detail = { ...detail, title: "Generated title" };
		appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
		expect(
			await screen.findByRole("heading", { name: "Generated title" }),
		).toBeInTheDocument();
	});

	it("shows errors with the provider response", async () => {
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", {
							parentId: "u1",
							content: [],
							generation: {
								status: "error",
								error: {
									code: "provider_error",
									message: "Bad request from provider",
									status: 400,
									details: '{"error":{"type":"invalid_request"}}',
								},
							},
						}),
					],
				}),
			),
		]);
		await renderApp("/c/c1");
		expect(
			await screen.findByText("Bad request from provider"),
		).toBeInTheDocument();
		const details = screen.getByText("Provider response").closest("details");
		expect(details).not.toBeNull();
		await userEvent.click(screen.getByText("Provider response"));
		expect(details).toHaveAttribute("open");
		expect(details).toHaveTextContent('"type": "invalid_request"');
	});

	it.each([
		[
			"the usage page on a ChatGPT usage limit",
			{
				code: "quota_exceeded",
				message:
					"The ChatGPT usage limit was reached. See https://chatgpt.com/settings/usage",
				status: 429,
			},
			"Check your ChatGPT usage",
			"https://chatgpt.com/settings/usage",
		],
		[
			"the provider settings on a failed ChatGPT sign-in",
			{
				code: "authentication_failed",
				message: "Sign in to ChatGPT again",
			},
			"Open provider settings",
			"/settings/providers",
		],
	])("links to %s", async (_, error, label, href) => {
		mockApi([
			[
				"GET",
				/^\/api\/providers$/,
				() => [{ id: "p", name: null, type: "chatgpt" }],
			],
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", {
							parentId: "u1",
							content: [],
							generation: { provider: "p", status: "error", error },
						}),
					],
				}),
			),
		]);
		await renderApp("/c/c1");
		const reply = await screen.findByRole("article", {
			name: "Assistant message",
		});
		expect(
			await within(reply).findByRole("link", { name: label }),
		).toHaveAttribute("href", href);
	});

	it("shows in a reply's last row that it failed or was aborted", async () => {
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1"),
						...(["error", "aborted", "complete", "running"] as const).map(
							(status, i, all) =>
								message.reply(status, {
									parentId: all[i - 1] ?? "u1",
									text: `Text of ${status}`,
									createdAt: 2,
									generation: { model: "model-x", status },
								}),
						),
					],
				}),
			),
		]);
		await renderApp("/c/c1");
		const replies = await screen.findAllByRole("article", {
			name: "Assistant message",
		});
		const rest = `model-x · ${formatDateTime(2)}`;
		expect(
			replies.map((reply) => dateTime(reply).parentElement?.textContent),
		).toEqual([`Failed · ${rest}`, `Aborted · ${rest}`, rest, rest]);
		for (const reply of replies) {
			expect(dateTime(reply).closest(".sticky-above-composer")).not.toBeNull();
		}
		expect(screen.getAllByText("Failed")).toHaveLength(1);
		expect(screen.getAllByText("Aborted")).toHaveLength(1);
	});

	it("shows a live error event", async () => {
		mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", {
							parentId: "u1",
							generation: { status: "running" },
						}),
					],
				}),
			),
		]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.has("g-a1")).toBe(true));
		streams.emit("g-a1", {
			type: "error",
			error: { code: "rate_limited", message: "Too many requests" },
			content: null,
		});
		expect(await screen.findByText("Too many requests")).toBeInTheDocument();
		expect(screen.getByText("Failed")).toBeInTheDocument();
	});

	it("sends on Enter when ui.submitKey is enter", async () => {
		const api = mockApi([
			detailRoute(() =>
				conversation.detail("c1", {
					messages: [
						message.user("u1", { text: "Q" }),
						message.reply("a1", { parentId: "u1", text: "Reply a1" }),
					],
				}),
			),
			[
				"GET",
				/^\/api\/config\/app$/,
				() => ({
					defaultPresetId: null,
					titleGeneration: null,
					ui: { submitKey: "enter" },
				}),
			],
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => new Reply(409, { error: { code: "conflict", message: "Nope" } }),
			],
		]);
		await renderApp("/c/c1");
		await screen.findByText("Reply a1");
		await waitFor(() =>
			expect(api.requests.some((r) => r.path === "/api/config/app")).toBe(true),
		);
		expect(await screen.findByText("Enter")).toHaveAttribute(
			"title",
			"Enter to send, Shift+Enter for a new line",
		);
		const textbox = screen.getByRole("textbox", { name: "Message" });
		await userEvent.type(textbox, "Hi{Enter}");
		await waitFor(() =>
			expect(
				api.requests.some(
					(r) =>
						r.method === "POST" && r.path === "/api/conversations/c1/messages",
				),
			).toBe(true),
		);
		expect(await screen.findByText("Nope")).toBeInTheDocument();
		expect(textbox).toHaveValue("Hi");
	});

	describe("branches", () => {
		// u1 ─ a1 ─ u2 ─ a2
		//    └ a1b (active)
		const branched = () => [
			message.user("u1", { text: "Question", createdAt: 1 }),
			message.reply("a1", { parentId: "u1", text: "Reply a1", createdAt: 2 }),
			message.user("u2", { parentId: "a1", text: "Follow-up", createdAt: 3 }),
			message.reply("a2", { parentId: "u2", text: "Reply a2", createdAt: 4 }),
			message.reply("a1b", { parentId: "u1", text: "Reply a1b", createdAt: 5 }),
		];

		// Keeps the active leaf like the server does.
		function branchedApi(activeLeafId: string): ApiRoute[] {
			let detail = conversation.detail("c1", {
				title: "Chat",
				activeLeafId,
				messages: branched(),
			});
			return [
				detailRoute(() => detail),
				[
					"PATCH",
					/^\/api\/conversations\/c1$/,
					({ body }) => {
						if (
							typeof body === "object" &&
							body !== null &&
							"activeLeafId" in body &&
							typeof body.activeLeafId === "string"
						) {
							detail = { ...detail, activeLeafId: body.activeLeafId };
						}
						const { messages: _, ...rest } = detail;
						return rest;
					},
				],
			];
		}

		async function chooseRegenerate(article: HTMLElement, name: string) {
			await userEvent.click(
				within(article).getByRole("button", { name: "Regenerate" }),
			);
			await userEvent.click(await screen.findByRole("menuitem", { name }));
		}

		it("switches to the newest leaf under the selected sibling", async () => {
			const api = mockApi(branchedApi("a1b"));
			const { router } = await renderApp("/c/c1?m=a1b");
			const reply = await screen.findByRole("article", {
				name: "Assistant message",
			});
			expect(within(reply).getByText("Reply a1b")).toBeInTheDocument();
			expect(within(reply).getByText("2/2")).toBeInTheDocument();
			expect(
				within(reply).getByRole("button", { name: "Next version" }),
			).toBeDisabled();
			const question = screen.getByRole("article", { name: "User message" });
			expect(
				within(question).queryByRole("button", { name: "Previous version" }),
			).toBeNull();

			await userEvent.click(
				within(reply).getByRole("button", { name: "Previous version" }),
			);
			expect(await screen.findByText("Reply a2")).toBeInTheDocument();
			expect(screen.getByText("Reply a1")).toBeInTheDocument();
			expect(screen.queryByText("Reply a1b")).toBeNull();
			const patch = api.requests.find((r) => r.method === "PATCH");
			expect(patch?.path).toBe("/api/conversations/c1");
			expect(patch?.body).toEqual({ activeLeafId: "a2" });
			await waitFor(() => expect(router.state.location.search).toEqual({}));
			const first = screen.getAllByRole("article", {
				name: "Assistant message",
			})[0];
			expect(first && within(first).getByText("1/2")).toBeInTheDocument();

			const patchIndex = api.requests.findIndex((r) => r.method === "PATCH");
			await waitFor(() =>
				expect(
					api.requests
						.slice(patchIndex)
						.some(
							(r) => r.method === "GET" && r.path === "/api/conversations/c1",
						),
				).toBe(true),
			);
			expect(await screen.findByText("Reply a2")).toBeInTheDocument();
			expect(screen.queryByText("Reply a1b")).toBeNull();
		});

		it("restores the server state when switching fails", async () => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						activeLeafId: "a1b",
						messages: branched(),
					}),
				),
				[
					"PATCH",
					/^\/api\/conversations\/c1$/,
					() =>
						new Reply(400, {
							error: { code: "invalid_reference", message: "Bad leaf" },
						}),
				],
			]);
			await renderApp("/c/c1");
			await userEvent.click(
				await screen.findByRole("button", { name: "Previous version" }),
			);
			expect(await screen.findByText("Bad leaf")).toBeInTheDocument();
			expect(await screen.findByText("Reply a1b")).toBeInTheDocument();
			expect(screen.queryByText("Reply a2")).toBeNull();
		});

		// Like `branchedApi("a1b")`, with posts that add `u3` and its reply
		// `a3` under the given parent and move the active leaf there. Requests
		// wait for their gate, and PATCH requests fail with `patchError`.
		function postingApi({
			patchGate,
			postGate,
			patchError,
		}: {
			patchGate?: Promise<void>;
			postGate?: Promise<void>;
			patchError?: Reply;
		}) {
			let detail = conversation.detail("c1", {
				title: "Chat",
				activeLeafId: "a1b",
				messages: branched(),
			});
			const parentOf = (body: unknown) =>
				typeof body === "object" &&
				body !== null &&
				"parentId" in body &&
				typeof body.parentId === "string"
					? body.parentId
					: "";
			const routes: ApiRoute[] = [
				detailRoute(() => detail),
				[
					"PATCH",
					/^\/api\/conversations\/c1$/,
					async ({ body }) => {
						await patchGate;
						if (patchError !== undefined) return patchError;
						if (
							typeof body === "object" &&
							body !== null &&
							"activeLeafId" in body &&
							typeof body.activeLeafId === "string"
						) {
							detail = { ...detail, activeLeafId: body.activeLeafId };
						}
						const { messages: _, ...rest } = detail;
						return rest;
					},
				],
				[
					"POST",
					/^\/api\/conversations\/c1\/messages$/,
					async ({ body }) => {
						await postGate;
						const messages = [
							message.user("u3", {
								parentId: parentOf(body),
								text: "Sent after switching",
								createdAt: 6,
							}),
							message.reply("a3", {
								parentId: "u3",
								text: "Reply a3",
								createdAt: 7,
							}),
						];
						detail = {
							...detail,
							activeLeafId: "a3",
							messages: [...detail.messages, ...messages],
						};
						return { messages, generation: null };
					},
				],
			];
			return routes;
		}

		async function switchAndSend() {
			const reply = await screen.findByRole("article", {
				name: "Assistant message",
			});
			await userEvent.click(
				within(reply).getByRole("button", { name: "Previous version" }),
			);
			expect(await screen.findByText("Reply a2")).toBeInTheDocument();
			await userEvent.type(
				screen.getByRole("textbox", { name: "Message" }),
				"Sent after switching",
			);
			await userEvent.click(screen.getByRole("button", { name: "Send" }));
		}

		it("posts a message sent while switching after the switch settles", async () => {
			const gate = deferred();
			const api = mockApi(postingApi({ patchGate: gate.promise }));
			await renderApp("/c/c1");
			await switchAndSend();
			const methods = () =>
				api.requests
					.filter((r) => r.method !== "GET")
					.map((r) => `${r.method} ${r.path}`);
			await waitFor(() =>
				expect(methods()).toEqual(["PATCH /api/conversations/c1"]),
			);
			expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
				"Sent after switching",
			);

			gate.resolve();
			expect(await screen.findByText("Reply a3")).toBeInTheDocument();
			expect(methods()).toEqual([
				"PATCH /api/conversations/c1",
				"POST /api/conversations/c1/messages",
			]);
			expect(api.requests.find((r) => r.method === "POST")?.body).toEqual({
				parentId: "a2",
				message: {
					role: "user",
					content: [{ type: "text", text: "Sent after switching" }],
				},
				generate: {},
			});
			expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
			const postIndex = api.requests.findIndex((r) => r.method === "POST");
			await waitFor(() =>
				expect(
					api.requests
						.slice(postIndex)
						.some(
							(r) => r.method === "GET" && r.path === "/api/conversations/c1",
						),
				).toBe(true),
			);
			expect(screen.getByText("Sent after switching")).toBeInTheDocument();
			expect(screen.getByText("Reply a3")).toBeInTheDocument();
			expect(screen.getByText("Reply a2")).toBeInTheDocument();
		});

		it("still posts to the chosen branch when the switch fails", async () => {
			const gate = deferred();
			const api = mockApi(
				postingApi({
					patchGate: gate.promise,
					patchError: new Reply(400, {
						error: { code: "invalid_reference", message: "Bad leaf" },
					}),
				}),
			);
			await renderApp("/c/c1");
			await switchAndSend();
			gate.resolve();
			expect(await screen.findByText("Bad leaf")).toBeInTheDocument();
			expect(await screen.findByText("Reply a3")).toBeInTheDocument();
			expect(api.requests.find((r) => r.method === "POST")?.body).toMatchObject(
				{ parentId: "a2" },
			);
			const postIndex = api.requests.findIndex((r) => r.method === "POST");
			await waitFor(() =>
				expect(
					api.requests
						.slice(postIndex)
						.some(
							(r) => r.method === "GET" && r.path === "/api/conversations/c1",
						),
				).toBe(true),
			);
			expect(screen.getByText("Reply a3")).toBeInTheDocument();
			expect(screen.queryByText("Reply a1b")).toBeNull();
		});

		it("switches after a pending post and keeps the chosen branch", async () => {
			const gate = deferred();
			const patchGate = deferred();
			const api = mockApi(
				postingApi({ postGate: gate.promise, patchGate: patchGate.promise }),
			);
			await renderApp("/c/c1");
			await userEvent.type(
				await screen.findByRole("textbox", { name: "Message" }),
				"Sent after switching",
			);
			await userEvent.click(screen.getByRole("button", { name: "Send" }));
			await waitFor(() =>
				expect(api.requests.some((r) => r.method === "POST")).toBe(true),
			);
			const reply = screen.getByRole("article", { name: "Assistant message" });
			await userEvent.click(
				within(reply).getByRole("button", { name: "Previous version" }),
			);
			expect(await screen.findByText("Reply a2")).toBeInTheDocument();
			expect(api.requests.some((r) => r.method === "PATCH")).toBe(false);

			gate.resolve();
			await waitFor(() =>
				expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
					activeLeafId: "a2",
				}),
			);
			expect(api.requests.find((r) => r.method === "POST")?.body).toMatchObject(
				{ parentId: "a1b" },
			);
			// The posted reply does not take over while the switch is pending.
			expect(screen.getByText("Reply a2")).toBeInTheDocument();
			expect(screen.queryByText("Reply a3")).toBeNull();

			patchGate.resolve();
			const patchIndex = api.requests.findIndex((r) => r.method === "PATCH");
			await waitFor(() =>
				expect(
					api.requests
						.slice(patchIndex)
						.some(
							(r) => r.method === "GET" && r.path === "/api/conversations/c1",
						),
				).toBe(true),
			);
			expect(screen.getByText("Reply a2")).toBeInTheDocument();
			expect(screen.queryByText("Reply a3")).toBeNull();
		});

		it("puts off the refetch of an event until the queued changes have settled", async () => {
			const gate = deferred();
			const api = mockApi(postingApi({ patchGate: gate.promise }));
			await renderApp("/c/c1");
			const detailCalls = () =>
				api.requests.filter(
					(r) => r.method === "GET" && r.path === "/api/conversations/c1",
				).length;
			const listCalls = () =>
				api.requests.filter((r) => r.path === "/api/conversations").length;
			await switchAndSend();
			const detailBefore = detailCalls();
			const listBefore = listCalls();

			appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
			await waitFor(() => expect(listCalls()).toBeGreaterThan(listBefore));
			appEvents().onOpen();
			await waitFor(() => expect(listCalls()).toBeGreaterThan(listBefore + 1));
			expect(detailCalls()).toBe(detailBefore);
			expect(screen.getByText("Reply a2")).toBeInTheDocument();
			expect(screen.queryByText("Reply a1b")).toBeNull();

			gate.resolve();
			expect(await screen.findByText("Reply a3")).toBeInTheDocument();
			await waitFor(() => expect(detailCalls()).toBeGreaterThan(detailBefore));
			expect(screen.getByText("Reply a2")).toBeInTheDocument();
		});

		it("edits a user message as a new sibling", async () => {
			const detail = conversation.detail("c1", {
				activeLeafId: "a2",
				messages: branched(),
			});
			const api = mockApi([
				detailRoute(() => detail),
				[
					"POST",
					/^\/api\/conversations\/c1\/messages$/,
					() => ({
						messages: [
							message.user("u2b", {
								parentId: "a1",
								text: "Edited",
								createdAt: 6,
							}),
							message.reply("a3", {
								parentId: "u2b",
								createdAt: 6,
								generation: { status: "running" },
							}),
						],
						generation: { id: "g-a3", messageId: "a3" },
					}),
				],
			]);
			await renderApp("/c/c1");
			const followUp = (await screen.findByText("Follow-up")).closest(
				"article",
			);
			if (followUp === null) throw new Error("no article");
			await userEvent.click(
				within(followUp).getByRole("button", { name: "Edit" }),
			);
			const editor = await screen.findByRole("textbox", {
				name: "Edit message",
			});
			expect(editor).toHaveValue("Follow-up");
			await waitFor(() => expect(editor).toHaveFocus());
			await userEvent.clear(editor);
			await userEvent.type(editor, "Edited");
			await userEvent.click(
				within(followUp).getByRole("button", { name: "Send" }),
			);

			await waitFor(() => expect(streams.has("g-a3")).toBe(true));
			const post = api.requests.find((r) => r.method === "POST");
			expect(post?.body).toEqual({
				parentId: "a1",
				message: { role: "user", content: [{ type: "text", text: "Edited" }] },
				generate: {},
			});
			expect(
				screen.queryByRole("textbox", { name: "Edit message" }),
			).toBeNull();
			const edited = screen.getByText("Edited").closest("article");
			if (edited === null) throw new Error("no article");
			expect(within(edited).getByText("2/2")).toBeInTheDocument();
			expect(screen.queryByText("Follow-up")).toBeNull();
			expect(screen.queryByText("Reply a2")).toBeNull();
		});

		it("does not empty the editor before closing it when an edit is sent", async () => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						activeLeafId: "a2",
						messages: branched(),
					}),
				),
				[
					"POST",
					/^\/api\/conversations\/c1\/messages$/,
					() => ({
						messages: [
							message.user("u2b", {
								parentId: "a1",
								text: "Edited",
								createdAt: 6,
							}),
							message.reply("a3", {
								parentId: "u2b",
								createdAt: 6,
								generation: { status: "running" },
							}),
						],
						generation: { id: "g-a3", messageId: "a3" },
					}),
				],
			]);
			await renderApp("/c/c1");
			const followUp = (await screen.findByText("Follow-up")).closest(
				"article",
			);
			if (followUp === null) throw new Error("no article");
			await userEvent.click(
				within(followUp).getByRole("button", { name: "Edit" }),
			);
			const editor = await screen.findByRole("textbox", {
				name: "Edit message",
			});
			await userEvent.clear(editor);
			await userEvent.type(editor, "Edited{Meta>}{Enter}{/Meta}");

			await waitFor(() => expect(editor).not.toBeInTheDocument());
			// The removed element keeps what it showed last.
			expect(editor).toHaveValue("Edited");
		});

		it.each([
			{
				status: 404,
				code: "not_found",
				notice: "This conversation no longer exists.",
			},
			{
				status: 400,
				code: "bad_request",
				notice: "Could not get the latest version of this conversation: Broken",
			},
		])(
			"keeps an edit when fetching the conversation again fails with $status",
			async ({ status, code, notice }) => {
				let failing = false;
				mockApi([
					[
						"GET",
						/^\/api\/conversations\/c1$/,
						() =>
							failing
								? new Reply(status, { error: { code, message: "Broken" } })
								: conversation.detail("c1", {
										title: "Chat",
										activeLeafId: "a2",
										messages: branched(),
									}),
					],
				]);
				await renderApp("/c/c1");
				const followUp = (await screen.findByText("Follow-up")).closest(
					"article",
				);
				if (followUp === null) throw new Error("no article");
				await userEvent.click(
					within(followUp).getByRole("button", { name: "Edit" }),
				);
				const editor = await screen.findByRole("textbox", {
					name: "Edit message",
				});
				await userEvent.type(editor, " again");

				failing = true;
				appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
				expect(await screen.findByRole("alert")).toHaveTextContent(notice);
				// The same element: it was not mounted again.
				expect(editor).toBeInTheDocument();
				expect(editor).toHaveValue("Follow-up again");
				expect(document.title).toBe("Chat - Chat AI Workbench");

				failing = false;
				appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
				await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
				expect(editor).toBeInTheDocument();
				expect(editor).toHaveValue("Follow-up again");
			},
		);

		it("edits a root message under no parent", async () => {
			const api = mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question", createdAt: 1 }),
							message.reply("a1", { parentId: "u1", createdAt: 2 }),
						],
					}),
				),
				[
					"POST",
					/^\/api\/conversations\/c1\/messages$/,
					() => ({
						messages: [
							message.user("u1b", { text: "Better", createdAt: 3 }),
							message.reply("a1b", {
								parentId: "u1b",
								createdAt: 3,
								generation: { status: "running" },
							}),
						],
						generation: { id: "g-a1b", messageId: "a1b" },
					}),
				],
			]);
			await renderApp("/c/c1");
			const question = (await screen.findByText("Question")).closest("article");
			if (question === null) throw new Error("no article");
			await userEvent.click(
				within(question).getByRole("button", { name: "Edit" }),
			);
			const editor = await screen.findByRole("textbox", {
				name: "Edit message",
			});
			await userEvent.clear(editor);
			await userEvent.type(editor, "Better{Meta>}{Enter}{/Meta}");
			await waitFor(() =>
				expect(api.requests.find((r) => r.method === "POST")?.body).toEqual({
					parentId: null,
					message: {
						role: "user",
						content: [{ type: "text", text: "Better" }],
					},
					generate: {},
				}),
			);
			expect(await screen.findByText("Better")).toBeInTheDocument();
			expect(screen.getByText("2/2")).toBeInTheDocument();
		});

		it("cancels an edit without sending", async () => {
			const api = mockApi([
				detailRoute(() => conversation.detail("c1", { messages: branched() })),
			]);
			await renderApp("/c/c1");
			const question = (await screen.findByText("Question")).closest("article");
			if (question === null) throw new Error("no article");
			await userEvent.click(
				within(question).getByRole("button", { name: "Edit" }),
			);
			const editor = await screen.findByRole("textbox", {
				name: "Edit message",
			});
			expect(within(question).queryByRole("time")).toBeNull();
			await userEvent.type(editor, " changed");
			await userEvent.click(
				within(question).getByRole("button", { name: "Cancel" }),
			);
			await answerUnsaved("Discard changes");
			expect(screen.getByText("Question")).toBeInTheDocument();
			expect(dateTime(question)).toBeInTheDocument();
			expect(
				screen.queryByRole("textbox", { name: "Edit message" }),
			).toBeNull();

			await userEvent.click(
				within(question).getByRole("button", { name: "Edit" }),
			);
			const reopened = await screen.findByRole("textbox", {
				name: "Edit message",
			});
			expect(reopened).toHaveValue("Question");
			await userEvent.type(reopened, "{Escape}");
			expect(
				screen.queryByRole("textbox", { name: "Edit message" }),
			).toBeNull();
			expect(api.requests.some((r) => r.method === "POST")).toBe(false);
		});

		it("regenerates a reply without a generation after its user message", async () => {
			const manual = branched().map((m) =>
				m.id === "a2" ? { ...m, generation: null } : m,
			);
			const api = mockApi([
				detailRoute(() =>
					conversation.detail("c1", { activeLeafId: "a2", messages: manual }),
				),
				[
					"POST",
					/^\/api\/conversations\/c1\/messages$/,
					() => ({
						messages: [
							message.reply("a2b", {
								parentId: "u2",
								createdAt: 6,
								generation: { status: "running" },
							}),
						],
						generation: { id: "g-a2b", messageId: "a2b" },
					}),
				],
			]);
			await renderApp("/c/c1");
			const reply = (await screen.findByText("Reply a2")).closest("article");
			if (reply === null) throw new Error("no article");
			await chooseRegenerate(reply, "Regenerate");
			await waitFor(() => expect(streams.has("g-a2b")).toBe(true));
			// Without a generation there are no settings of its own to send.
			expect(api.requests.find((r) => r.method === "POST")?.body).toEqual({
				parentId: "u2",
				generate: {},
			});
			expect(
				api.requests.some(
					(r) =>
						r.path.startsWith("/api/generations/") ||
						r.url.searchParams.get("parentId") === "u2",
				),
			).toBe(false);
			expect(screen.queryByText("Reply a2")).toBeNull();
			expect(screen.getByText("Generating…")).toBeInTheDocument();
			expect(screen.getByText("2/2")).toBeInTheDocument();
		});

		it("shows the actions of each message as icon buttons", async () => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", { parentId: "u1", text: "Reply a1" }),
						],
					}),
				),
			]);
			await renderApp("/c/c1");
			const reply = (await screen.findByText("Reply a1")).closest("article");
			const question = screen.getByText("Question").closest("article");
			if (reply === null || question === null) throw new Error("no article");
			const labels = (article: HTMLElement) =>
				within(article)
					.getAllByRole("button")
					.map((button) => button.getAttribute("aria-label"));
			expect(labels(reply)).toEqual([
				"Copy",
				"Regenerate",
				"Generation details",
			]);
			expect(labels(question)).toEqual(["Copy", "Edit"]);
			for (const button of within(reply).getAllByRole("button")) {
				expect(button).toHaveTextContent("");
				expect(button).toBeEnabled();
			}

			await userEvent.click(
				within(reply).getByRole("button", { name: "Regenerate" }),
			);
			const items = await screen.findAllByRole("menuitem");
			expect(items.map((item) => item.textContent)).toEqual([
				"Regenerate",
				"Regenerate with changes…",
			]);
			for (const item of items) {
				expect(item).not.toHaveAttribute("aria-disabled");
			}
		});

		it("disables edit and regenerate while a reply is generating", async () => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", { parentId: "u1", text: "Reply a1" }),
							message.user("u2", { parentId: "a1", text: "Follow-up" }),
							message.reply("a2", {
								parentId: "u2",
								generation: { status: "running" },
							}),
						],
					}),
				),
			]);
			await renderApp("/c/c1");
			await waitFor(() => expect(streams.has("g-a2")).toBe(true));
			const reply = screen.getByText("Reply a1").closest("article");
			if (reply === null) throw new Error("no article");
			// Both regenerate items are disabled, so the icon is too.
			expect(
				within(reply).getByRole("button", { name: "Regenerate" }),
			).toBeDisabled();
			expect(within(reply).getByRole("button", { name: "Copy" })).toBeEnabled();
			const question = screen.getByText("Question").closest("article");
			if (question === null) throw new Error("no article");
			expect(
				within(question).getByRole("button", { name: "Edit" }),
			).toBeDisabled();
		});

		it("copies the text parts as Markdown", async () => {
			const user_ = userEvent.setup();
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", {
								parentId: "u1",
								content: [
									{ type: "reasoning", text: "Hidden" },
									{
										type: "tool-call",
										toolCallId: "c1",
										toolName: "web_fetch",
										input: { url: "https://example.com" },
									},
									{
										type: "tool-result",
										toolCallId: "c1",
										toolName: "web_fetch",
										isError: false,
										output: { title: "Example" },
									},
									{ type: "text", text: "**Bold** and `code`" },
								],
							}),
						],
					}),
				),
			]);
			await renderApp("/c/c1");
			// Tool parts are shown but not copied.
			expect(
				await screen.findByRole("button", { name: /web_fetch/ }),
			).toBeInTheDocument();
			const reply = (await screen.findByText("Bold")).closest("article");
			if (reply === null) throw new Error("no article");
			expect(dateTime(reply)).toBeInTheDocument();
			await user_.click(within(reply).getByRole("button", { name: "Copy" }));
			await waitFor(async () =>
				expect(await navigator.clipboard.readText()).toBe(
					"**Bold** and `code`",
				),
			);
			expect(
				await screen.findByText("Copied to the clipboard"),
			).toBeInTheDocument();

			const question = screen.getByRole("article", { name: "User message" });
			expect(dateTime(question)).toBeInTheDocument();
			await user_.click(within(question).getByRole("button", { name: "Copy" }));
			await waitFor(async () =>
				expect(await navigator.clipboard.readText()).toBe("Question"),
			);
		});
	});

	describe("citations", () => {
		const marker = "\ue200cite\ue202turn0search0\ue201";
		const reply = message.reply("a1", {
			parentId: "u1",
			content: [
				{ type: "text", text: `Rust is fast.${marker}` },
				{
					type: "source",
					sourceId: "turn0search0",
					url: "https://www.rust-lang.org/",
					title: "Rust Programming Language",
					attribution: "Rust",
				},
			],
		});

		it("shows a reply's citations with their sources", async () => {
			const user_ = userEvent.setup();
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [message.user("u1", { text: "Q" }), reply],
					}),
				),
			]);
			await renderApp("/c/c1");
			await user_.click(
				await screen.findByRole("button", { name: "Citation: Rust" }),
			);
			expect(
				await screen.findByRole("link", { name: "Rust Programming Language" }),
			).toHaveAttribute("href", "https://www.rust-lang.org/");
		});

		it("copies citations as links", async () => {
			const user_ = userEvent.setup();
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [message.user("u1", { text: "Q" }), reply],
					}),
				),
			]);
			await renderApp("/c/c1");
			const article = (
				await screen.findByRole("button", { name: "Citation: Rust" })
			).closest("article");
			if (article === null) throw new Error("no article");
			await user_.click(within(article).getByRole("button", { name: "Copy" }));
			await waitFor(async () =>
				expect(await navigator.clipboard.readText()).toBe(
					"Rust is fast. ([Rust](https://www.rust-lang.org/))",
				),
			);
		});
	});

	describe("tool calls", () => {
		const hash = "b".repeat(64);
		const rawHash = "c".repeat(64);
		const fetchCall = {
			type: "tool-call",
			toolCallId: "t1",
			toolName: "web_fetch",
			input: { url: "https://example.com/a" },
		} satisfies ContentPart;
		const fetchResult = {
			type: "tool-result",
			toolCallId: "t1",
			toolName: "web_fetch",
			isError: false,
			output: {
				url: "https://example.com/a",
				finalUrl: "https://example.com/b",
				title: "Example article",
			},
			body: { blobHash: hash, mediaType: "text/markdown; charset=utf-8" },
			raw: { blobHash: rawHash, mediaType: "text/html" },
		} satisfies ContentPart;

		it("shows each call collapsed with its status and loads the body when opened", async () => {
			const user_ = userEvent.setup();
			const api = mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", {
								parentId: "u1",
								content: [
									fetchCall,
									{
										type: "tool-call",
										toolCallId: "t2",
										toolName: "lookup",
										input: { q: "x" },
									},
									{
										type: "tool-call",
										toolCallId: "t3",
										toolName: "web_fetch",
										input: { url: "https://example.com/c" },
									},
									fetchResult,
									{
										type: "tool-result",
										toolCallId: "t2",
										toolName: "lookup",
										isError: true,
										output: { message: "No such entry" },
									},
									{ type: "text", text: "The summary" },
								],
								generation: { status: "aborted" },
							}),
						],
					}),
				),
				[
					"GET",
					/^\/api\/blobs\/(\w+)$/,
					() =>
						new Response("# Article\n\nThe fetched text", {
							headers: { "Content-Type": "text/markdown; charset=utf-8" },
						}),
				],
			]);
			await renderApp("/c/c1");
			// Consecutive calls are grouped under one collapsed line.
			const group = await screen.findByRole("button", {
				name: /web_fetch ×2 · lookup/,
			});
			expect(group).toHaveTextContent("Error");
			expect(group).toHaveAttribute("aria-expanded", "false");
			expect(
				screen.queryByRole("button", { name: /Example article/ }),
			).toBeNull();
			await user_.click(group);
			const fetched = screen.getByRole("button", {
				name: /Example article/,
			});
			expect(fetched).toHaveTextContent("web_fetch");
			expect(fetched).toHaveTextContent("https://example.com/b");
			expect(fetched).toHaveTextContent("Done");
			expect(fetched).toHaveAttribute("aria-expanded", "false");
			expect(screen.getByRole("button", { name: /^lookup/ })).toHaveTextContent(
				"Error",
			);
			expect(
				screen.getByRole("button", { name: /example\.com\/c/ }),
			).toHaveTextContent("Aborted");
			// Results are shown with their calls only.
			expect(
				screen
					.getAllByRole("button", { name: /web_fetch|lookup/ })
					.filter((button) => button !== group),
			).toHaveLength(3);
			expect(screen.queryByText("The fetched text")).toBeNull();
			expect(api.requests.some((r) => r.path.startsWith("/api/blobs/"))).toBe(
				false,
			);

			await user_.click(fetched);
			const body = await screen.findByRole("region", { name: "Body" });
			// A Markdown body is rendered as Markdown.
			expect(
				await within(body).findByRole("heading", { name: "Article" }),
			).toBeInTheDocument();
			expect(body).toHaveTextContent("The fetched text");
			expect(api.requests.map((r) => r.path)).toContain(`/api/blobs/${hash}`);
			expect(screen.getByRole("region", { name: "Input" })).toHaveTextContent(
				'"url": "https://example.com/a"',
			);
			expect(
				within(screen.getByRole("region", { name: "Output" })).getByRole(
					"row",
					{ name: "title Example article" },
				),
			).toBeInTheDocument();
			const raw = screen.getByRole("link", { name: /raw response/ });
			expect(raw).toHaveAttribute("href", `/api/blobs/${rawHash}`);
			expect(raw).toHaveAttribute("target", "_blank");
		});

		it("shows a call as running until its result arrives", async () => {
			mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", {
								parentId: "u1",
								generation: { status: "running" },
							}),
						],
					}),
				),
			]);
			await renderApp("/c/c1");
			await waitFor(() => expect(streams.has("g-a1")).toBe(true));
			streams.emit(
				"g-a1",
				{
					type: "started",
					generationId: "g-a1",
					conversationId: "c1",
					purpose: "reply",
					messageId: "a1",
				},
				{ type: "part", index: 0, part: fetchCall },
			);
			const call = await screen.findByRole("button", {
				name: /example\.com\/a/,
			});
			expect(call).toHaveTextContent("Running");
			streams.emit("g-a1", { type: "part", index: 1, part: fetchResult });
			await waitFor(() => expect(call).toHaveTextContent("Done"));
			expect(call).toHaveTextContent("Example article");
		});
	});

	describe("drafts", () => {
		const textbox = () => screen.getByRole("textbox", { name: "Message" });

		function twoConversations(post?: ApiRoute) {
			return mockApi([
				detailRoute(() =>
					conversation.detail("c1", {
						title: "Chat",
						messages: [
							message.user("u1", { text: "Question" }),
							message.reply("a1", { parentId: "u1", text: "Reply a1" }),
						],
					}),
				),
				[
					"GET",
					/^\/api\/conversations\/c2$/,
					() =>
						conversation.detail("c2", {
							title: "Other",
							messages: [
								message.user("v1", { text: "Other question" }),
								message.reply("b1", { parentId: "v1", text: "Reply b1" }),
							],
						}),
				],
				...(post === undefined ? [] : [post]),
			]);
		}

		async function open(
			router: Awaited<ReturnType<typeof renderApp>>["router"],
			conversationId: string,
			shown: string,
		) {
			await act(() =>
				router.navigate({
					to: "/c/$conversationId",
					params: { conversationId },
				}),
			);
			expect(await screen.findByText(shown)).toBeInTheDocument();
		}

		it("keeps the unsent text when coming back from other pages", async () => {
			twoConversations();
			const { router } = await renderApp("/c/c1");
			const user_ = userEvent.setup();
			await user_.type(
				await screen.findByRole("textbox", { name: "Message" }),
				"Half-written{Enter}message",
			);

			await act(() => router.navigate({ to: "/" }));
			expect(
				await screen.findByRole("heading", { name: "New chat" }),
			).toBeInTheDocument();
			expect(textbox()).toHaveValue("");

			await open(router, "c2", "Other question");
			expect(textbox()).toHaveValue("");
			await user_.type(textbox(), "For c2");

			await open(router, "c1", "Question");
			expect(textbox()).toHaveValue("Half-written\nmessage");

			await open(router, "c2", "Other question");
			expect(textbox()).toHaveValue("For c2");
		});

		it("forgets the text once it is sent", async () => {
			twoConversations([
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => ({
					messages: [
						message.user("u2", { parentId: "a1", text: "Follow-up" }),
						message.reply("a2", {
							parentId: "u2",
							generation: { status: "running" },
						}),
					],
					generation: { id: "g-a2", messageId: "a2" },
				}),
			]);
			const { router } = await renderApp("/c/c1");
			const user_ = userEvent.setup();
			await user_.type(
				await screen.findByRole("textbox", { name: "Message" }),
				"Follow-up",
			);
			await user_.keyboard("{Meta>}{Enter}{/Meta}");
			await waitFor(() => expect(textbox()).toHaveValue(""));

			await open(router, "c2", "Other question");
			await open(router, "c1", "Question");
			expect(textbox()).toHaveValue("");
		});
	});

	it("reports a missing conversation", async () => {
		mockApi();
		await renderApp("/c/c1");
		expect(
			await screen.findByText("This conversation does not exist."),
		).toBeInTheDocument();
	});
});
