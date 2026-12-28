import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { Toaster } from "../../components/ui/sonner.tsx";
import { useComposerInput } from "./composer/use-composer-input.ts";
import { MessageEditor } from "./message-editor.tsx";

const TRACKED = "https://x.com/user/status/123?s=46&t=abc";
const CLEAN = "https://x.com/user/status/123";

function Editor({
	initialText,
	...props
}: Omit<ComponentProps<typeof MessageEditor>, "input"> & {
	initialText: string;
}) {
	return <MessageEditor {...props} input={useComposerInput({ initialText })} />;
}

function setup() {
	render(
		<>
			<Editor
				initialText="note: "
				submitKey="mod+enter"
				onSubmit={vi.fn(async () => {})}
				onCancel={() => {}}
			/>
			<Toaster />
		</>,
	);
	return screen.getByRole<HTMLTextAreaElement>("textbox", {
		name: "Edit message",
	});
}

describe("MessageEditor paste", () => {
	it("removes tracking parameters from pasted URLs and can undo", async () => {
		const textbox = setup();
		textbox.setSelectionRange(6, 6);
		fireEvent.paste(textbox, { clipboardData: { getData: () => TRACKED } });
		await waitFor(() => expect(textbox).toHaveValue(`note: ${CLEAN}`));
		await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
		expect(textbox).toHaveValue(`note: ${TRACKED}`);
	});

	it("leaves a paste without changes to the browser", () => {
		const textbox = setup();
		const notPrevented = fireEvent.paste(textbox, {
			clipboardData: { getData: () => "https://example.com/a" },
		});
		expect(notPrevented).toBe(true);
	});
});

describe("MessageEditor keys", () => {
	function setupKeys(props: { disabled?: boolean } = {}) {
		const onSubmit = vi.fn(() => Promise.reject(new Error("failed")));
		const onCancel = vi.fn();
		render(
			<Editor
				initialText="text"
				submitKey="mod+enter"
				onSubmit={onSubmit}
				onCancel={onCancel}
				{...props}
			/>,
		);
		const textbox = screen.getByRole("textbox", { name: "Edit message" });
		return { textbox, onSubmit, onCancel };
	}

	it("cancels on Escape, but not while an IME is composing", () => {
		const { textbox, onCancel } = setupKeys();
		fireEvent.keyDown(textbox, { key: "Escape", isComposing: true });
		fireEvent.keyDown(textbox, { key: "Escape", keyCode: 229 });
		expect(onCancel).not.toHaveBeenCalled();
		fireEvent.keyDown(textbox, { key: "Escape" });
		expect(onCancel).toHaveBeenCalledOnce();
	});

	it("keeps the text when sending fails", async () => {
		const { textbox, onSubmit } = setupKeys();
		await userEvent.type(textbox, " 2{Meta>}{Enter}{/Meta}");
		expect(onSubmit).toHaveBeenCalledWith({ text: "text 2", files: [] });
		await waitFor(() => expect(textbox).not.toHaveAttribute("readonly"));
		expect(textbox).toHaveValue("text 2");
	});

	it("can be written in but not sent while disabled", async () => {
		const { textbox, onSubmit } = setupKeys({ disabled: true });
		await userEvent.type(textbox, " 2{Meta>}{Enter}{/Meta}");
		expect(textbox).toHaveValue("text 2");
		expect(onSubmit).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
	});
});
