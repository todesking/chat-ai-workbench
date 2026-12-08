import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import type { SubmitKey } from "../../lib/api-types.ts";
import { Composer } from "./composer.tsx";

function setup(submitKey: SubmitKey, onSubmit = vi.fn(async () => {})) {
	render(<Composer submitKey={submitKey} onSubmit={onSubmit} />);
	const textbox = screen.getByRole("textbox", { name: "Message" });
	return { textbox, onSubmit, user: userEvent.setup() };
}

describe("Composer", () => {
	it("has an icon-only Send button and a hint with a title", () => {
		setup("mod+enter");
		expect(screen.getByRole("button", { name: "Send" })).toHaveTextContent("");
		const hint = screen.getByText("Cmd/Ctrl + Enter");
		expect(hint).toHaveAttribute("title", "Cmd/Ctrl+Enter to send");
	});

	describe("with mod+enter", () => {
		it("sends on Cmd+Enter and Ctrl+Enter", async () => {
			const { textbox, onSubmit, user } = setup("mod+enter");
			await user.type(textbox, "hello");
			await user.keyboard("{Meta>}{Enter}{/Meta}");
			expect(onSubmit).toHaveBeenLastCalledWith("hello");
			await waitFor(() => expect(textbox).toHaveValue(""));

			await user.type(textbox, "again");
			await user.keyboard("{Control>}{Enter}{/Control}");
			expect(onSubmit).toHaveBeenLastCalledWith("again");
			expect(onSubmit).toHaveBeenCalledTimes(2);
		});

		it("inserts a new line on Enter", async () => {
			const { textbox, onSubmit, user } = setup("mod+enter");
			await user.type(textbox, "line 1{Enter}line 2");
			expect(textbox).toHaveValue("line 1\nline 2");
			expect(onSubmit).not.toHaveBeenCalled();
		});
	});

	describe("with enter", () => {
		it("sends on Enter and inserts a new line on Shift+Enter", async () => {
			const { textbox, onSubmit, user } = setup("enter");
			await user.type(textbox, "line 1{Shift>}{Enter}{/Shift}line 2");
			expect(textbox).toHaveValue("line 1\nline 2");
			expect(onSubmit).not.toHaveBeenCalled();
			await user.keyboard("{Enter}");
			expect(onSubmit).toHaveBeenCalledWith("line 1\nline 2");
		});
	});

	it.each(["mod+enter", "enter"] as const)(
		"does not send while an IME is composing (%s)",
		async (submitKey) => {
			const { textbox, onSubmit, user } = setup(submitKey);
			await user.type(textbox, "かんじ");
			fireEvent.keyDown(textbox, { key: "Enter", isComposing: true });
			fireEvent.keyDown(textbox, {
				key: "Enter",
				metaKey: true,
				isComposing: true,
			});
			fireEvent.keyDown(textbox, { key: "Enter", keyCode: 229 });
			expect(onSubmit).not.toHaveBeenCalled();
			fireEvent.keyDown(textbox, {
				key: "Enter",
				metaKey: submitKey === "mod+enter",
			});
			expect(onSubmit).toHaveBeenCalledWith("かんじ");
		},
	);

	it("does not send blank text", async () => {
		const { textbox, onSubmit, user } = setup("enter");
		await user.type(textbox, "   ");
		await user.keyboard("{Enter}");
		expect(onSubmit).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
	});

	it("keeps the text when sending fails", async () => {
		const { textbox, user } = setup(
			"mod+enter",
			vi.fn(async () => {
				throw new Error("nope");
			}),
		);
		await user.type(textbox, "keep me");
		await user.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(textbox).not.toHaveAttribute("readonly"));
		expect(textbox).toHaveValue("keep me");
	});

	it("shows a stop button while generating", async () => {
		const onStop = vi.fn();
		const onSubmit = vi.fn(async () => {});
		render(
			<Composer
				submitKey="enter"
				onSubmit={onSubmit}
				onStop={onStop}
				generating
			/>,
		);
		expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
		expect(screen.getByRole("button", { name: "Stop" })).toHaveTextContent("");
		await userEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(onStop).toHaveBeenCalled();
		await userEvent.type(screen.getByRole("textbox"), "x{Enter}");
		expect(onSubmit).not.toHaveBeenCalled();
	});

	describe("Escape", () => {
		const renderGenerating = (props: {
			generating?: boolean;
			stopping?: boolean;
		}) => {
			const onStop = vi.fn();
			render(
				<Composer
					submitKey="enter"
					onSubmit={vi.fn(async () => {})}
					onStop={onStop}
					{...props}
				/>,
			);
			return { onStop, textbox: screen.getByRole("textbox") };
		};

		it("stops the generation", () => {
			const { onStop, textbox } = renderGenerating({ generating: true });
			fireEvent.keyDown(textbox, { key: "Escape" });
			expect(onStop).toHaveBeenCalledTimes(1);
		});

		it("does nothing when not generating", () => {
			const { onStop, textbox } = renderGenerating({});
			fireEvent.keyDown(textbox, { key: "Escape" });
			expect(onStop).not.toHaveBeenCalled();
		});

		it("does nothing while stopping", () => {
			const { onStop, textbox } = renderGenerating({
				generating: true,
				stopping: true,
			});
			fireEvent.keyDown(textbox, { key: "Escape" });
			expect(onStop).not.toHaveBeenCalled();
		});

		it("does nothing while an IME is composing", () => {
			const { onStop, textbox } = renderGenerating({ generating: true });
			fireEvent.keyDown(textbox, { key: "Escape", isComposing: true });
			fireEvent.keyDown(textbox, { key: "Escape", keyCode: 229 });
			expect(onStop).not.toHaveBeenCalled();
		});
	});

	it("starts from the initial text with the caret at the end", () => {
		render(
			<Composer
				submitKey="enter"
				onSubmit={vi.fn(async () => {})}
				initialText={"> quote\n\nWhy?"}
				autoFocus
			/>,
		);
		const textbox = screen.getByRole("textbox", { name: "Message" });
		if (!(textbox instanceof HTMLTextAreaElement)) throw new Error("no text");
		expect(textbox).toHaveValue("> quote\n\nWhy?");
		expect(textbox).toHaveFocus();
		expect(textbox.selectionStart).toBe(textbox.value.length);
		expect(textbox.selectionEnd).toBe(textbox.value.length);
	});

	it("ignores a submit from a form in a portal inside the toolbar", async () => {
		const onSubmit = vi.fn(async () => {});
		render(
			<Composer
				submitKey="enter"
				onSubmit={onSubmit}
				toolbar={createPortal(
					<form>
						<button type="submit">Apply</button>
					</form>,
					document.body,
				)}
			/>,
		);
		await userEvent.type(
			screen.getByRole("textbox", { name: "Message" }),
			"hi",
		);
		await userEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(onSubmit).not.toHaveBeenCalled();
		expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("hi");
	});

	it("does not take the focus without autoFocus", () => {
		render(<Composer submitKey="enter" onSubmit={vi.fn(async () => {})} />);
		expect(screen.getByRole("textbox", { name: "Message" })).not.toHaveFocus();
	});
});
