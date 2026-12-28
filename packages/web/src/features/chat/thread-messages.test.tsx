import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversation, message } from "../../test-fixtures.ts";
import { mockApi, renderApp } from "../../test-utils.tsx";

const rendered = vi.hoisted(() => vi.fn());

vi.mock("./message-view.tsx", async (importOriginal) => {
	const original = await importOriginal<typeof import("./message-view.tsx")>();
	const { MessageView } = original;
	return {
		...original,
		MessageView: (props: Parameters<typeof MessageView>[0]) => {
			rendered(props.message.id);
			return <MessageView {...props} />;
		},
	};
});

describe("typing in the editor of a message", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		["on the main thread", "Main thread", "u1"],
		["in an aside", "Aside", "x1"],
	])("does not render the messages again %s", async (_, name, id) => {
		const { matchMedia } = window;
		vi.stubGlobal("matchMedia", (query: string) =>
			Object.assign(matchMedia(query), { matches: true }),
		);
		mockApi([
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				() =>
					conversation.detail("c1", {
						activeLeafId: "a1",
						messages: [
							message.user("u1"),
							message.reply("a1", { parentId: "u1" }),
							message.user("x1", {
								parentId: "a1",
								aside: { quote: "Text" },
							}),
							message.reply("xa1", { parentId: "x1" }),
						],
					}),
			],
		]);
		await renderApp("/c/c1?aside=xa1");
		const article = (await screen.findByText(`Text of ${id}`)).closest(
			"article",
		);
		if (article === null) throw new Error("no message");
		expect(article.closest("section, aside")).toHaveAccessibleName(name);
		await userEvent.click(
			within(article).getByRole("button", { name: "Edit" }),
		);
		const editor = within(article).getByRole("textbox", {
			name: "Edit message",
		});
		expect(rendered).toHaveBeenCalledWith(id);
		rendered.mockClear();
		await userEvent.type(editor, " changed");
		expect(editor).toHaveValue(`Text of ${id} changed`);
		expect(rendered).not.toHaveBeenCalled();
	});
});
