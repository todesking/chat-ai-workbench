import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentPart, Message } from "../../api/types.ts";
import { conversation, message } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import { mockApi, renderApp } from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

const compaction = {
	type: "compaction",
	providerMetadata: { openai: { itemId: "cmp_1", encryptedContent: "enc" } },
} satisfies ContentPart;
const text = (value: string): ContentPart => ({ type: "text", text: value });
const reasoning: ContentPart = { type: "reasoning", text: "Hmm" };
const call = {
	type: "tool-call",
	toolCallId: "t1",
	toolName: "web_fetch",
	input: { url: "https://example.com/a" },
} satisfies ContentPart;
const result = {
	type: "tool-result",
	toolCallId: "t1",
	toolName: "web_fetch",
	isError: false,
	output: { title: "Example article" },
} satisfies ContentPart;

const DIVIDER = "Earlier history compacted";

function serve(...replies: Message[]) {
	mockApi([
		[
			"GET",
			/^\/api\/conversations\/c1$/,
			() =>
				conversation.detail("c1", {
					activeLeafId: "a1",
					messages: [message.user("u1", { text: "Question" }), ...replies],
				}),
		],
	]);
}

const reply = (content: ContentPart[]) =>
	message.reply("a1", { parentId: "u1", content });

const article = () =>
	screen.findByRole("article", { name: "Assistant message" });

// What the reply shows, from the top: its texts, the dividers and the headings
// of its groups.
function shown(element: HTMLElement): string[] {
	return [
		...element.querySelectorAll<HTMLElement>(
			"[data-message-text], button[aria-expanded], [data-slot=tooltip-trigger]",
		),
	]
		.filter((item) => item.textContent !== "")
		.map((item) => item.textContent ?? "");
}

describe("compactions in a reply", () => {
	beforeEach(() => {
		streams.reset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		["before the text", [compaction, text("Answer")], [DIVIDER, "Answer"]],
		["after the text", [text("Answer"), compaction], ["Answer", DIVIDER]],
		[
			"several times",
			[compaction, text("One"), compaction, text("Two"), compaction],
			[DIVIDER, "One", DIVIDER, "Two", DIVIDER],
		],
	])("are marked where they are: %s", async (_, content, expected) => {
		serve(reply(content));
		await renderApp("/c/c1");
		const element = await article();
		await waitFor(() => expect(shown(element)).toEqual(expected));
	});

	it("divide the reasoning and the tool calls around them", async () => {
		serve(reply([reasoning, call, compaction, result, reasoning, text("End")]));
		await renderApp("/c/c1");
		const element = await article();
		await waitFor(() =>
			expect(shown(element)).toEqual([
				"Reasoning · web_fetch",
				DIVIDER,
				"Reasoning",
				"End",
			]),
		);
		// The call has the result that came after the compaction.
		await userEvent.click(
			within(element).getByRole("button", { name: "Reasoning · web_fetch" }),
		);
		expect(
			within(element).getByRole("button", { name: /Example article/ }),
		).toHaveTextContent("Done");
	});

	it("are marked as they arrive", async () => {
		serve(
			message.reply("a1", {
				parentId: "u1",
				generation: { status: "running" },
			}),
		);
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
			{ type: "part", index: 0, part: call },
		);
		const element = await article();
		const running = await within(element).findByRole("button", {
			name: /example\.com\/a/,
		});
		expect(within(element).queryByText(DIVIDER)).toBeNull();

		streams.emit("g-a1", { type: "part", index: 1, part: compaction });
		expect(await within(element).findByText(DIVIDER)).toBeInTheDocument();
		expect(running).toHaveTextContent("Running");

		streams.emit(
			"g-a1",
			{ type: "part", index: 2, part: result },
			{ type: "part-start", index: 3, partType: "text" },
			{ type: "delta", index: 3, text: "Answer" },
		);
		await waitFor(() =>
			expect(shown(element).slice(-2)).toEqual([DIVIDER, "Answer"]),
		);
		expect(running).toHaveTextContent("Done");
	});

	it("are explained when pointed at and when touched", async () => {
		const user = userEvent.setup();
		serve(reply([compaction, text("Answer")]));
		await renderApp("/c/c1");
		const divider = await screen.findByRole("button", { name: DIVIDER });
		await user.hover(divider);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			/sent a summary in place of everything before this point.*cannot be read/,
		);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

		await user.pointer({ keys: "[TouchA]", target: divider });
		expect(await screen.findByRole("tooltip")).toBeInTheDocument();
	});

	it("are left out of what Copy takes and of the table of contents", async () => {
		const user = userEvent.setup();
		window.localStorage.clear();
		serve(reply([text("# One"), compaction, text("# Two")]));
		await renderApp("/c/c1");
		const element = await article();
		await within(element).findByText(DIVIDER);
		await user.click(within(element).getByRole("button", { name: "Copy" }));
		await waitFor(async () =>
			expect(await navigator.clipboard.readText()).toBe("# One\n\n# Two"),
		);

		await user.click(screen.getByRole("button", { name: "Table of contents" }));
		const toc = await screen.findByRole("navigation", {
			name: "Table of contents",
		});
		await within(toc).findByRole("button", { name: "Two" });
		expect(
			within(toc)
				.getAllByRole("button")
				.map((button) => button.textContent),
		).toEqual(["Question", "One", "Two"]);
		window.localStorage.clear();
	});

	it("are marked in an aside too", async () => {
		serve(
			reply([text("Answer")]),
			message.user("x1", {
				parentId: "a1",
				text: "Explain",
				aside: { quote: "Answer" },
			}),
			message.reply("xa1", {
				parentId: "x1",
				content: [compaction, text("Aside answer")],
			}),
		);
		await renderApp("/c/c1?aside=x1");
		const pane = await screen.findByRole("dialog", { name: "Aside" });
		expect(await within(pane).findByText(DIVIDER)).toBeInTheDocument();
		expect(screen.getAllByText(DIVIDER)).toHaveLength(1);
	});
});
