import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Toaster } from "../ui/sonner.tsx";
import { MessageEditor } from "./message-editor.tsx";

const TRACKED = "https://x.com/user/status/123?s=46&t=abc";
const CLEAN = "https://x.com/user/status/123";

function setup() {
	render(
		<>
			<MessageEditor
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
