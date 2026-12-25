import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../api/types.ts";
import { conversation, message } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import { mockApi, Reply, renderApp } from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

const NOTE = /older tool results? left out/;

function serve(replies: () => Message[]) {
	return mockApi([
		[
			"GET",
			/^\/api\/conversations\/c1$/,
			() =>
				conversation.detail("c1", {
					activeLeafId: "a1",
					messages: [message.user("u1", { text: "Question" }), ...replies()],
				}),
		],
		[
			"GET",
			/^\/api\/generations\/[^/]+$/,
			() => new Reply(500, { error: { code: "internal", message: "No" } }),
		],
	]);
}

const reply = (elidedToolResults: number, text = "Answer") =>
	message.reply("a1", {
		parentId: "u1",
		content: [{ type: "text", text }],
		generation: { elidedToolResults },
	});

const article = () =>
	screen.findByRole("article", { name: "Assistant message" });

describe("the count of the tool results left out of a reply", () => {
	beforeEach(() => {
		streams.reset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("is not shown when there are none", async () => {
		serve(() => [reply(0)]);
		await renderApp("/c/c1");
		const element = await article();
		await within(element).findByText("Answer");
		expect(within(element).queryByText(NOTE)).toBeNull();
		expect(
			within(element).queryByRole("button", { name: "Details" }),
		).toBeNull();
	});

	it.each([
		[1, "1 older tool result left out"],
		[12, "12 older tool results left out"],
	])("is shown between the text and the model: %i", async (count, label) => {
		serve(() => [reply(count)]);
		await renderApp("/c/c1");
		const element = await article();
		const text = await within(element).findByText("Answer");
		const note = within(element).getByRole("button", { name: label });
		const model = within(element).getByText(/model-1/);
		const follows = Node.DOCUMENT_POSITION_FOLLOWING;
		expect(text.compareDocumentPosition(note) & follows).toBeTruthy();
		expect(note.compareDocumentPosition(model) & follows).toBeTruthy();
	});

	it("follows the LLM calls of a running reply, then the saved reply", async () => {
		let saved = message.reply("a1", {
			parentId: "u1",
			generation: { status: "running" },
		});
		serve(() => [saved]);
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
			{ type: "llm-call-start", call: 0, elidedToolResults: 0 },
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Let me see." },
		);
		const element = await article();
		await within(element).findByText("Let me see.");
		expect(within(element).queryByText(NOTE)).toBeNull();

		streams.emit("g-a1", {
			type: "llm-call-start",
			call: 1,
			elidedToolResults: 1,
		});
		await within(element).findByText("1 older tool result left out");
		streams.emit("g-a1", {
			type: "llm-call-start",
			call: 2,
			elidedToolResults: 4,
		});
		await within(element).findByText("4 older tool results left out");

		saved = reply(5, "Finished");
		streams.emit("g-a1", {
			type: "finished",
			finishReason: "stop",
			usage: null,
			content: [{ type: "text", text: "Finished" }],
		});
		expect(
			await within(element).findByText("5 older tool results left out"),
		).toBeInTheDocument();
	});

	it("is explained when pointed at and when touched", async () => {
		const user = userEvent.setup();
		serve(() => [reply(2)]);
		await renderApp("/c/c1");
		const note = await screen.findByRole("button", { name: NOTE });
		await user.hover(note);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			/save context.*short text.*still in the conversation/,
		);
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

		await user.pointer({ keys: "[TouchA]", target: note });
		expect(await screen.findByRole("tooltip")).toBeInTheDocument();
	});

	it("leads to the details of the reply's generation", async () => {
		serve(() => [reply(2)]);
		await renderApp("/c/c1");
		await userEvent.click(
			await screen.findByRole("button", { name: "Details" }),
		);
		const sheet = await screen.findByRole("dialog", {
			name: "Generation details",
		});
		expect(within(sheet).getByText("g-a1")).toBeInTheDocument();
	});

	it("is left out of what Copy takes and of the table of contents", async () => {
		const user = userEvent.setup();
		window.localStorage.clear();
		serve(() => [reply(2, "# One")]);
		await renderApp("/c/c1");
		const element = await article();
		await within(element).findByText(NOTE);
		await user.click(within(element).getByRole("button", { name: "Copy" }));
		await waitFor(async () =>
			expect(await navigator.clipboard.readText()).toBe("# One"),
		);

		await user.click(screen.getByRole("button", { name: "Table of contents" }));
		const toc = await screen.findByRole("navigation", {
			name: "Table of contents",
		});
		await within(toc).findByRole("button", { name: "One" });
		expect(
			within(toc)
				.getAllByRole("button")
				.map((button) => button.textContent),
		).toEqual(["Question", "One"]);
		window.localStorage.clear();
	});

	it("is shown in an aside too", async () => {
		serve(() => [
			reply(0),
			message.user("x1", {
				parentId: "a1",
				text: "Explain",
				aside: { quote: "Answer" },
			}),
			message.reply("xa1", {
				parentId: "x1",
				generation: { elidedToolResults: 3 },
			}),
		]);
		await renderApp("/c/c1?aside=x1");
		const pane = await screen.findByRole("dialog", { name: "Aside" });
		expect(
			await within(pane).findByText("3 older tool results left out"),
		).toBeInTheDocument();
		expect(screen.getAllByText(NOTE)).toHaveLength(1);
	});
});
