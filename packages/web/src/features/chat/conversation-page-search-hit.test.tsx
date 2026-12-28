import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../api/queries.ts";
import type { Message } from "../../api/types.ts";
import { conversation, message } from "../../test-fixtures.ts";
import {
	type ApiRoute,
	expectNameInTooltip,
	mockApi,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

// u1 ─ a1 ─ u2 ─ a2 (active)
//    │    └ x1 [the quote] ─ xa1
//    └ a1b ─ u3 ─ a3
function messages(): Message[] {
	return [
		message.user("u1", { text: "Plan a trip to Kyoto", createdAt: 1 }),
		message.reply("a1", {
			parentId: "u1",
			text: "Kyoto has many temples.",
			createdAt: 2,
		}),
		message.user("u2", { parentId: "a1", text: "Which ones?", createdAt: 3 }),
		message.reply("a2", {
			parentId: "u2",
			text: "Kinkaku-ji and Ginkaku-ji.",
			createdAt: 4,
		}),
		message.user("x1", {
			parentId: "a1",
			text: "Explain the temples",
			createdAt: 5,
			aside: { quote: "the quote" },
		}),
		message.reply("xa1", {
			parentId: "x1",
			text: "Temples in KYOTO are old.",
			createdAt: 6,
		}),
		message.reply("a1b", {
			parentId: "u1",
			text: "Osaka is close.",
			createdAt: 7,
		}),
		message.user("u3", { parentId: "a1b", text: "And food?", createdAt: 8 }),
		message.reply("a3", {
			parentId: "u3",
			text: "Try okonomiyaki in Osaka.",
			createdAt: 9,
		}),
	];
}

// Serves the conversation and moves its active leaf on PATCH, like the server.
function conversationApi(): ApiRoute[] {
	let current = conversation.detail("c1", {
		activeLeafId: "a2",
		messages: messages(),
	});
	return [
		["GET", /^\/api\/conversations\/c1$/, () => current],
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
					current = { ...current, activeLeafId: body.activeLeafId };
				}
				const { messages: _, ...rest } = current;
				return rest;
			},
		],
	];
}

function stubWidth(wide: boolean) {
	vi.stubGlobal("matchMedia", (query: string) =>
		Object.assign(new EventTarget(), {
			matches: wide,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
		}),
	);
}

// The elements scrolled into view: messages by id, the others (the ends of
// the threads) as "end".
function recordScrolls(): string[] {
	const scrolled: string[] = [];
	vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
		this: Element,
	) {
		const id = this.getAttribute("data-message-id");
		scrolled.push(id ?? "end");
	});
	return scrolled;
}

function article(scope: HTMLElement, id: string): HTMLElement {
	const found = scope.querySelector<HTMLElement>(
		`article[data-message-id="${id}"]`,
	);
	if (found === null) throw new Error(`no message ${id}`);
	return found;
}

describe("ConversationPage opened from the search page", () => {
	beforeEach(() => {
		mockApi(conversationApi());
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("shows the search and clears hit and q from the URL", async () => {
		const { router } = await renderApp("/c/c1?m=a3&hit=u3&q=osaka");
		expect(await screen.findByText("Search: osaka")).toBeInTheDocument();
		const clear = screen.getByRole("button", { name: "Clear search" });
		await expectNameInTooltip(clear, "Clear search");
		await userEvent.click(clear);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ m: "a3" }),
		);
		expect(screen.queryByText(/^Search:/)).toBeNull();
		// The branch shown is kept.
		expect(screen.getByText("Try okonomiyaki in Osaka.")).toBeInTheDocument();
	});

	it("shows no search without q", async () => {
		await renderApp("/c/c1?hit=u2");
		expect(await screen.findByText("Which ones?")).toBeInTheDocument();
		expect(screen.queryByText(/^Search:/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
	});

	it("scrolls to the hit once when the conversation opens", async () => {
		const scrolled = recordScrolls();
		const { queryClient } = await renderApp("/c/c1?m=a3&hit=u3&q=food");
		const main = await screen.findByRole("region", { name: "Main thread" });
		// After the scroll to the end of the opened conversation.
		await waitFor(() => expect(scrolled).toEqual(["end", "u3"]));
		expect(article(main, "u3")).toBeInTheDocument();

		// Neither a refetch nor a branch switch, which keep `hit`, scrolls again.
		await act(() =>
			queryClient.invalidateQueries({
				queryKey: queryKeys.conversation("c1"),
			}),
		);
		const reply = article(main, "a1b");
		await userEvent.click(
			within(reply).getByRole("button", { name: "Previous version" }),
		);
		await waitFor(() =>
			expect(within(main).getByText("Which ones?")).toBeInTheDocument(),
		);
		expect(scrolled).toEqual(["end", "u3"]);
	});

	it("scrolls to a hit in the aside pane", async () => {
		stubWidth(true);
		const scrolled = recordScrolls();
		await renderApp("/c/c1?aside=xa1&hit=xa1&q=kyoto");
		const pane = await screen.findByRole("complementary", { name: "Aside" });
		await waitFor(() => expect(scrolled).toEqual(["end", "end", "xa1"]));
		expect(article(pane, "xa1")).toBeInTheDocument();
	});

	it("scrolls to a hit in the aside sheet of narrow screens", async () => {
		stubWidth(false);
		const scrolled = recordScrolls();
		await renderApp("/c/c1?aside=xa1&hit=x1&q=kyoto");
		const sheet = await screen.findByRole("dialog", { name: "Aside" });
		await waitFor(() => expect(scrolled).toEqual(["end", "end", "x1"]));
		expect(article(sheet, "x1")).toBeInTheDocument();
	});

	it("does not scroll without a hit", async () => {
		const scrolled = recordScrolls();
		await renderApp("/c/c1?q=kyoto");
		expect(await screen.findByText("Which ones?")).toBeInTheDocument();
		expect(scrolled).toEqual(["end"]);
	});
});

describe("search term highlight", () => {
	let highlights: Map<string, Set<Range>>;

	beforeEach(() => {
		highlights = new Map();
		vi.stubGlobal("CSS", { highlights });
		vi.stubGlobal("Highlight", class extends Set<Range> {});
		mockApi(conversationApi());
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function highlighted(): string[] {
		return [...(highlights.get("search-match") ?? [])]
			.filter((range) => range.startContainer.isConnected)
			.map((range) => range.toString());
	}

	it("highlights the terms in the message texts of both threads", async () => {
		stubWidth(true);
		const { unmount } = await renderApp("/c/c1?aside=xa1&q=kyoto");
		await screen.findByRole("complementary", { name: "Aside" });
		await waitFor(() =>
			expect(highlighted().sort()).toEqual(["KYOTO", "Kyoto", "Kyoto"]),
		);
		unmount();
		expect(highlights.has("search-match")).toBe(false);
	});

	it("follows branch switches and leaves the composer alone", async () => {
		const { router } = await renderApp("/c/c1?q=osaka");
		await screen.findByText("Which ones?");
		await userEvent.type(
			screen.getByRole("textbox", { name: "Message" }),
			"osaka",
		);
		expect(highlighted()).toEqual([]);
		const main = screen.getByRole("region", { name: "Main thread" });
		await userEvent.click(
			within(article(main, "a1")).getByRole("button", {
				name: "Next version",
			}),
		);
		await waitFor(() => expect(highlighted()).toEqual(["Osaka", "Osaka"]));
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
			}),
		);
		await waitFor(() => expect(highlights.has("search-match")).toBe(false));
	});
});
