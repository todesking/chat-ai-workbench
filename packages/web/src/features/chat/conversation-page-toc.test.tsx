import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../api/types.ts";
import { conversation, message } from "../../test-fixtures.ts";
import { mockApi, renderApp } from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

// u1 ─ a1 ─ u2 ─ a2 (active)
//       └ x1 [Intro] ─ xa1
function messages(): Message[] {
	return [
		message.user("u1", {
			text: "First question\nwith a second line",
			createdAt: 1,
		}),
		message.reply("a1", {
			parentId: "u1",
			content: [
				{ type: "reasoning", text: "# Thinking heading\n\nHmm." },
				{
					type: "text",
					// The citation's text is not part of the heading's.
					text: "# Intro\n\nText.\n\n## Detail with `code`\n\nMore.\n\n# Summary\ue200cite\ue202s1\ue201\n\nEnd.",
				},
				{
					type: "source",
					sourceId: "s1",
					title: "Source",
					attribution: "Site",
				},
			],
			createdAt: 2,
		}),
		message.user("u2", {
			parentId: "a1",
			text: "Second question",
			createdAt: 3,
		}),
		message.reply("a2", {
			parentId: "u2",
			text: "No headings here.",
			createdAt: 4,
		}),
		message.user("x1", {
			parentId: "a1",
			text: "Explain",
			createdAt: 5,
			aside: { quote: "Intro" },
		}),
		message.reply("xa1", {
			parentId: "x1",
			text: "# Aside heading\n\nAside text.",
			createdAt: 6,
		}),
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

// A width that can change: returns the function changing it.
function stubChangingWidth(wide: boolean) {
	const lists = new Map<string, EventTarget & { matches: boolean }>();
	vi.stubGlobal("matchMedia", (query: string) => {
		let list = lists.get(query);
		if (list === undefined) {
			list = Object.assign(new EventTarget(), {
				matches: wide,
				media: query,
				onchange: null,
				addListener: () => {},
				removeListener: () => {},
			});
			lists.set(query, list);
		}
		return list;
	});
	return (next: boolean) =>
		act(() => {
			for (const list of lists.values()) {
				list.matches = next;
				list.dispatchEvent(new Event("change"));
			}
		});
}

// Lets the headings be collected again after a DOM change (batched to the
// next frame) and the result render.
async function nextFrames() {
	for (let i = 0; i < 2; i++) {
		await act(
			() =>
				new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
		);
	}
}

const tocButton = () =>
	screen.getByRole("button", { name: "Table of contents" });
const toc = () =>
	screen.queryByRole("navigation", { name: "Table of contents" });

// The entries as nested lists of their labels.
type Outline = (string | [string, Outline])[];
function outline(list: HTMLElement): Outline {
	return [...list.children].map((item) => {
		const label = item.querySelector(":scope > button")?.textContent ?? "";
		const children = item.querySelector<HTMLElement>(":scope > ul");
		return children === null ? label : [label, outline(children)];
	});
}

function tocOutline(): Outline {
	const nav = toc();
	const list = nav?.querySelector<HTMLElement>(":scope > ul");
	if (list == null) throw new Error("no table of contents");
	return outline(list);
}

async function openConversation(path = "/c/c1") {
	mockApi([
		[
			"GET",
			/^\/api\/conversations\/c1$/,
			() =>
				conversation.detail("c1", { activeLeafId: "a2", messages: messages() }),
		],
	]);
	const app = await renderApp(path);
	await screen.findByText("No headings here.");
	return app;
}

describe("table of contents", () => {
	beforeEach(() => {
		window.localStorage.clear();
		stubWidth(true);
	});

	afterEach(() => {
		window.localStorage.clear();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("lists the main thread's user messages with their replies' headings", async () => {
		await openConversation();
		expect(toc()).toBeNull();
		expect(tocButton()).toHaveAttribute("aria-pressed", "false");

		await userEvent.click(tocButton());
		expect(tocButton()).toHaveAttribute("aria-pressed", "true");
		await waitFor(() =>
			expect(tocOutline()).toEqual([
				["First question", [["Intro", ["Detail with code"]], "Summary"]],
				"Second question",
			]),
		);
		const nav = toc();
		if (nav === null) throw new Error("no table of contents");
		expect(
			within(nav).getByRole("button", { name: "First question" }),
		).toHaveAttribute("title", "First question\nwith a second line");

		// Opening the reasoning leaves its headings out.
		const thread = screen.getByRole("region", { name: "Main thread" });
		await userEvent.click(
			within(thread).getByRole("button", { name: /Reasoning/ }),
		);
		expect(await within(thread).findByText("Thinking heading")).toBeVisible();
		await nextFrames();
		expect(tocOutline()).toEqual([
			["First question", [["Intro", ["Detail with code"]], "Summary"]],
			"Second question",
		]);
		expect(within(nav).queryByText("Aside heading")).toBeNull();
	});

	it.each([true, false])(
		"opens in a sheet while an aside is shown, keeping the column's state (shown: %s)",
		async (shown) => {
			window.localStorage.setItem("caw:conversation-toc", String(shown));
			const { router } = await openConversation();
			expect(toc() !== null).toBe(shown);

			await router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
				search: { aside: "x1" },
			});
			await screen.findByRole("complementary", { name: "Aside" });
			expect(toc()).toBeNull();
			expect(tocButton()).toHaveAttribute("aria-pressed", "false");

			await userEvent.click(tocButton());
			const sheet = await screen.findByRole("dialog", {
				name: "Table of contents",
			});
			await waitFor(() =>
				expect(tocOutline()).toEqual([
					["First question", [["Intro", ["Detail with code"]], "Summary"]],
					"Second question",
				]),
			);
			expect(within(sheet).queryByText("Aside heading")).toBeNull();
			await userEvent.click(
				within(sheet).getByRole("button", { name: "Summary" }),
			);
			await waitFor(() =>
				expect(
					screen.queryByRole("dialog", { name: "Table of contents" }),
				).toBeNull(),
			);
			expect(tocButton()).toHaveAttribute("aria-pressed", "false");
			expect(window.localStorage.getItem("caw:conversation-toc")).toBe(
				String(shown),
			);
			expect(router.state.location.search).toEqual({ aside: "x1" });

			await userEvent.click(
				screen.getByRole("button", { name: "Close aside" }),
			);
			await waitFor(() =>
				expect(
					screen.queryByRole("complementary", { name: "Aside" }),
				).toBeNull(),
			);
			await waitFor(() => expect(toc() !== null).toBe(shown));
			expect(tocButton()).toHaveAttribute("aria-pressed", String(shown));
			expect(screen.queryByRole("dialog")).toBeNull();
		},
	);

	it("closes the sheet when the aside closes while it is open", async () => {
		const { router } = await openConversation("/c/c1?aside=x1");
		await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(tocButton());
		await screen.findByRole("dialog", { name: "Table of contents" });
		// Hidden from the accessibility tree under the modal sheet.
		expect(
			screen.getByRole("button", { name: "Table of contents", hidden: true }),
		).toHaveAttribute("aria-pressed", "true");

		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
				search: {},
			}),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Table of contents" }),
			).toBeNull(),
		);
		expect(toc()).toBeNull();
		expect(tocButton()).toHaveAttribute("aria-pressed", "false");

		// Opening an aside again does not bring the sheet back.
		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
				search: { aside: "x1" },
			}),
		);
		await screen.findByRole("complementary", { name: "Aside" });
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("closes the sheet when the screen width changes", async () => {
		const setWide = stubChangingWidth(true);
		await openConversation("/c/c1?aside=x1");
		await screen.findByRole("complementary", { name: "Aside" });
		await userEvent.click(tocButton());
		await screen.findByRole("dialog", { name: "Table of contents" });

		// The aside moves into its own sheet.
		await setWide(false);
		await screen.findByRole("dialog", { name: "Aside" });
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Table of contents" }),
			).toBeNull(),
		);

		await setWide(true);
		await screen.findByRole("complementary", { name: "Aside" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(tocButton()).toHaveAttribute("aria-pressed", "false");
	});

	it("keeps being shown after a reload", async () => {
		await openConversation();
		await userEvent.click(tocButton());
		expect(toc()).not.toBeNull();

		cleanup();
		await openConversation();
		expect(toc()).not.toBeNull();
		expect(tocButton()).toHaveAttribute("aria-pressed", "true");

		await userEvent.click(tocButton());
		expect(toc()).toBeNull();
		cleanup();
		await openConversation();
		expect(toc()).toBeNull();
	});

	it("opens in a sheet on a narrow screen and closes it on choosing an entry", async () => {
		window.localStorage.setItem("caw:conversation-toc", "true");
		stubWidth(false);
		await openConversation();
		expect(toc()).toBeNull();

		await userEvent.click(tocButton());
		const sheet = await screen.findByRole("dialog", {
			name: "Table of contents",
		});
		await userEvent.click(
			await within(sheet).findByRole("button", { name: "Summary" }),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Table of contents" }),
			).toBeNull(),
		);

		// Not kept: the next visit starts with the sheet closed.
		cleanup();
		await openConversation();
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
