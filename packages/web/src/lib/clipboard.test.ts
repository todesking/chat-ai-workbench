import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeClipboardText } from "./clipboard.ts";

const TEXT = "first line\n\n\tsecond  line\n";

// jsdom has neither `navigator.clipboard` nor `document.execCommand`.
function stubProperty(target: object, name: string, value: unknown) {
	Object.defineProperty(target, name, { value, configurable: true });
}

describe("writeClipboardText", () => {
	afterEach(() => {
		Reflect.deleteProperty(navigator, "clipboard");
		Reflect.deleteProperty(document, "execCommand");
		document.getSelection()?.removeAllRanges();
		document.body.replaceChildren();
	});

	describe("with navigator.clipboard", () => {
		const execCommand = vi.fn(() => true);

		beforeEach(() => {
			execCommand.mockClear();
			stubProperty(document, "execCommand", execCommand);
		});

		it("uses it alone", async () => {
			const writeText = vi.fn(async () => {});
			stubProperty(navigator, "clipboard", { writeText });
			await writeClipboardText(TEXT);
			expect(writeText).toHaveBeenCalledExactlyOnceWith(TEXT);
			expect(execCommand).not.toHaveBeenCalled();
		});

		it("fails when it refuses, without trying the command", async () => {
			const refusal = new DOMException("Not allowed", "NotAllowedError");
			stubProperty(navigator, "clipboard", {
				writeText: vi.fn(async () => {
					throw refusal;
				}),
			});
			await expect(writeClipboardText(TEXT)).rejects.toBe(refusal);
			expect(execCommand).not.toHaveBeenCalled();
		});
	});

	describe("without navigator.clipboard", () => {
		// Sends the copy event as a browser does, and records what it was
		// given and what was selected then.
		function stubCopyCommand(result = true) {
			const copied: { data?: string; selected?: string; prevented?: boolean } =
				{};
			stubProperty(document, "execCommand", (command: string) => {
				expect(command).toBe("copy");
				copied.selected = document.getSelection()?.toString();
				const event = new Event("copy", { bubbles: true, cancelable: true });
				stubProperty(event, "clipboardData", {
					setData: (type: string, data: string) => {
						expect(type).toBe("text/plain");
						copied.data = data;
					},
				});
				document.body.dispatchEvent(event);
				copied.prevented = event.defaultPrevented;
				return result;
			});
			return copied;
		}

		it("copies the text as it is with the copy command", async () => {
			const copied = stubCopyCommand();
			await writeClipboardText(TEXT);
			expect(copied).toEqual({ data: TEXT, selected: TEXT, prevented: true });
		});

		it("leaves nothing behind", async () => {
			stubCopyCommand();
			await writeClipboardText(TEXT);
			expect(document.body).toBeEmptyDOMElement();
			expect(document.getSelection()?.rangeCount).toBe(0);
			const later = new Event("copy", { bubbles: true, cancelable: true });
			document.body.dispatchEvent(later);
			expect(later.defaultPrevented).toBe(false);
		});

		it("gives the focus and a backward selection back", async () => {
			stubCopyCommand();
			const paragraph = document.createElement("p");
			paragraph.textContent = "Selected text";
			const button = document.createElement("button");
			document.body.append(paragraph, button);
			button.focus();
			const node = paragraph.firstChild ?? paragraph;
			const selection = document.getSelection();
			selection?.setBaseAndExtent(node, 8, node, 2);

			await writeClipboardText(TEXT);
			expect(button).toHaveFocus();
			expect(selection?.anchorNode).toBe(node);
			expect(selection?.anchorOffset).toBe(8);
			expect(selection?.focusOffset).toBe(2);
		});

		it("gives the selection in a text field back", async () => {
			const field = document.createElement("textarea");
			field.value = "abcdef";
			document.body.append(field);
			field.focus();
			field.setSelectionRange(1, 3, "backward");
			stubCopyCommand();
			// As Chromium does when the document's selection moves elsewhere.
			const execCommand = document.execCommand;
			stubProperty(document, "execCommand", (command: string) => {
				field.setSelectionRange(0, 0);
				return execCommand.call(document, command);
			});

			await writeClipboardText(TEXT);
			expect(field).toHaveFocus();
			expect(field.selectionStart).toBe(1);
			expect(field.selectionEnd).toBe(3);
			expect(field.selectionDirection).toBe("backward");
		});

		it("fails and cleans up when the command fails", async () => {
			stubCopyCommand(false);
			await expect(writeClipboardText(TEXT)).rejects.toThrow(
				"The browser refused to copy",
			);
			expect(document.body).toBeEmptyDOMElement();
			expect(document.getSelection()?.rangeCount).toBe(0);
		});
	});
});
