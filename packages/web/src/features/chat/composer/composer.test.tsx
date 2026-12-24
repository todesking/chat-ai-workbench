import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubmitKey } from "../../../api/types.ts";
import { Toaster } from "../../../components/ui/sonner.tsx";
import { mockApi } from "../../../test-utils.tsx";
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
			expect(onSubmit).toHaveBeenLastCalledWith({ text: "hello", files: [] });
			await waitFor(() => expect(textbox).toHaveValue(""));

			await user.type(textbox, "again");
			await user.keyboard("{Control>}{Enter}{/Control}");
			expect(onSubmit).toHaveBeenLastCalledWith({ text: "again", files: [] });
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
			expect(onSubmit).toHaveBeenCalledWith({
				text: "line 1\nline 2",
				files: [],
			});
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
			expect(onSubmit).toHaveBeenCalledWith({ text: "かんじ", files: [] });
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

	describe("drafts", () => {
		const message = () => screen.getByRole("textbox", { name: "Message" });

		it("saves the text under draftKey and restores it on mount", async () => {
			const { unmount } = render(
				<Composer
					submitKey="enter"
					onSubmit={vi.fn(async () => {})}
					draftKey="k1"
					initialText="initial"
				/>,
			);
			expect(message()).toHaveValue("initial");
			await userEvent.clear(message());
			expect(sessionStorage.getItem("k1")).toBeNull();
			await userEvent.type(message(), "draft");
			expect(sessionStorage.getItem("k1")).toBe("draft");
			unmount();

			render(
				<Composer
					submitKey="enter"
					onSubmit={vi.fn(async () => {})}
					draftKey="k1"
					initialText="initial"
				/>,
			);
			expect(message()).toHaveValue("draft");
		});

		it("removes the draft after a successful send only", async () => {
			let fail = true;
			const onSubmit = vi.fn(async () => {
				if (fail) throw new Error("failed");
			});
			render(<Composer submitKey="enter" onSubmit={onSubmit} draftKey="k1" />);
			await userEvent.type(message(), "hello{Enter}");
			await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
			expect(message()).toHaveValue("hello");
			expect(sessionStorage.getItem("k1")).toBe("hello");

			fail = false;
			await userEvent.type(message(), "{Enter}");
			await waitFor(() => expect(message()).toHaveValue(""));
			expect(sessionStorage.getItem("k1")).toBeNull();
		});

		it("removes the draft when the send unmounts the composer", async () => {
			let unmountComposer = () => {};
			const onSubmit = vi.fn(async () => unmountComposer());
			const { unmount } = render(
				<Composer submitKey="enter" onSubmit={onSubmit} draftKey="k1" />,
			);
			unmountComposer = unmount;
			await userEvent.type(message(), "hello");
			expect(sessionStorage.getItem("k1")).toBe("hello");
			await userEvent.keyboard("{Enter}");
			await waitFor(() => expect(sessionStorage.getItem("k1")).toBeNull());
		});

		it("does not save without draftKey", async () => {
			render(<Composer submitKey="enter" onSubmit={vi.fn(async () => {})} />);
			await userEvent.type(message(), "hello");
			expect(sessionStorage.length).toBe(0);
		});

		it("shows the draft of another key and keeps the text when a key is set", async () => {
			sessionStorage.setItem("k2", "second");
			const composer = (draftKey: string | undefined) => (
				<Composer
					submitKey="enter"
					onSubmit={vi.fn(async () => {})}
					draftKey={draftKey}
				/>
			);
			const { rerender } = render(composer(undefined));
			await userEvent.type(message(), "unsaved");
			rerender(composer("k1"));
			expect(message()).toHaveValue("unsaved");
			expect(sessionStorage.getItem("k1")).toBeNull();
			await userEvent.type(message(), "!");
			expect(sessionStorage.getItem("k1")).toBe("unsaved!");

			rerender(composer("k2"));
			expect(message()).toHaveValue("second");
			rerender(composer("k1"));
			expect(message()).toHaveValue("unsaved!");
		});

		it("keeps working when sessionStorage throws", async () => {
			const spies = [
				vi.spyOn(Storage.prototype, "getItem"),
				vi.spyOn(Storage.prototype, "setItem"),
				vi.spyOn(Storage.prototype, "removeItem"),
			];
			for (const spy of spies) {
				spy.mockImplementation(() => {
					throw new DOMException("Denied", "SecurityError");
				});
			}
			try {
				const onSubmit = vi.fn(async () => {});
				render(
					<Composer submitKey="enter" onSubmit={onSubmit} draftKey="k1" />,
				);
				await userEvent.type(message(), "hello{Enter}");
				expect(onSubmit).toHaveBeenCalledWith({ text: "hello", files: [] });
				await waitFor(() => expect(message()).toHaveValue(""));
			} finally {
				for (const spy of spies) spy.mockRestore();
			}
		});
	});

	describe("pasting URLs", () => {
		const tracked = "https://example.com/a?utm_source=x&b=1";
		const clean = "https://example.com/a?b=1";

		function paste(textbox: HTMLElement, text: string) {
			return fireEvent.paste(textbox, {
				clipboardData: { getData: () => text },
			});
		}

		it("removes tracking parameters and can undo from the toast", async () => {
			const { textbox, user } = setup("mod+enter");
			render(<Toaster />);
			await user.type(textbox, "see ");
			paste(textbox, tracked);
			await waitFor(() => expect(textbox).toHaveValue(`see ${clean}`));
			await user.click(await screen.findByRole("button", { name: "Undo" }));
			expect(textbox).toHaveValue(`see ${tracked}`);
		});

		it("leaves a paste without tracking parameters to the browser", () => {
			const { textbox } = setup("mod+enter");
			expect(paste(textbox, "https://example.com/a?b=1")).toBe(true);
			expect(paste(textbox, "plain")).toBe(true);
		});

		it("leaves URLs inside pasted text alone", () => {
			const { textbox } = setup("mod+enter");
			expect(paste(textbox, `see ${tracked}`)).toBe(true);
			expect(paste(textbox, `[link](${tracked})`)).toBe(true);
		});
	});

	describe("attachments", () => {
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		function mockUploads() {
			return mockApi([
				[
					"POST",
					/^\/api\/blobs$/,
					({ body }) => {
						const file = body instanceof FormData ? body.get("file") : null;
						if (!(file instanceof File)) throw new Error("no file");
						return {
							hash: "a".repeat(64),
							mediaType: file.type,
							size: file.size,
							filename: file.name,
						};
					},
				],
			]);
		}

		const png = () =>
			new File([new Uint8Array([1])], "shot.png", { type: "image/png" });

		const part = {
			type: "file",
			blobHash: "a".repeat(64),
			mediaType: "image/png",
			filename: "shot.png",
		};

		it("attaches a pasted image", async () => {
			const api = mockUploads();
			const { textbox, onSubmit, user } = setup("enter");
			const notPrevented = fireEvent.paste(textbox, {
				clipboardData: { files: [png()], getData: () => "" },
			});
			expect(notPrevented).toBe(false);
			const list = await screen.findByRole("list", {
				name: "Attachments to send",
			});
			expect(within(list).getByText("shot.png")).toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole("button", { name: "Send" })).toBeEnabled(),
			);
			await user.click(screen.getByRole("button", { name: "Send" }));
			expect(onSubmit).toHaveBeenCalledWith({ text: "", files: [part] });
			expect(api.requests.map((r) => r.path)).toEqual(["/api/blobs"]);
			await waitFor(() =>
				expect(
					screen.queryByRole("list", { name: "Attachments to send" }),
				).toBeNull(),
			);
		});

		it("leaves a paste with text to the text box", () => {
			const api = mockUploads();
			const { textbox } = setup("enter");
			const notPrevented = fireEvent.paste(textbox, {
				clipboardData: { files: [png()], getData: () => "cell" },
			});
			expect(notPrevented).toBe(true);
			expect(api.requests).toEqual([]);
		});

		it("attaches dropped files", async () => {
			mockUploads();
			const { textbox, onSubmit, user } = setup("enter");
			const form = textbox.closest("form");
			if (form === null) throw new Error("no form");
			const dataTransfer = { types: ["Files"], files: [png()], dropEffect: "" };
			fireEvent.dragEnter(form, { dataTransfer });
			expect(fireEvent.dragOver(form, { dataTransfer })).toBe(false);
			expect(fireEvent.drop(form, { dataTransfer })).toBe(false);
			await user.type(textbox, "see");
			await waitFor(() =>
				expect(screen.getByRole("button", { name: "Send" })).toBeEnabled(),
			);
			await user.keyboard("{Enter}");
			expect(onSubmit).toHaveBeenCalledWith({ text: "see", files: [part] });
		});

		it("clears the attachments when the draft key changes", async () => {
			mockUploads();
			const composer = (draftKey: string) => (
				<Composer
					submitKey="enter"
					onSubmit={vi.fn(async () => {})}
					draftKey={draftKey}
				/>
			);
			const { rerender } = render(composer("k1"));
			await userEvent.upload(screen.getByLabelText("Files to attach"), png());
			expect(
				await screen.findByRole("list", { name: "Attachments to send" }),
			).toBeInTheDocument();
			rerender(composer("k2"));
			expect(
				screen.queryByRole("list", { name: "Attachments to send" }),
			).toBeNull();
		});
	});
});
