import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useState } from "react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../api/query-client.ts";
import {
	answerUnsaved,
	deferred,
	expectSubmitError,
	shownToasts,
	UNSAVED_QUESTION,
	UnsavedChangesHarness,
} from "../../test-utils.tsx";
import { Toaster } from "../ui/sonner.tsx";
import { FormDialog } from "./form-dialog.tsx";

type Props = Partial<Omit<ComponentProps<typeof FormDialog>, "unsaved">>;

const FAILURE_TITLE = 'Could not rename the project "Atlas"';

// Opens with the name "Atlas".
function RenameForm(props: Props) {
	const [name, setName] = useState("Atlas");
	return (
		<FormDialog
			title="Rename"
			description="Give it a name."
			submitLabel="Save"
			failureTitle={FAILURE_TITLE}
			unsaved={name !== "Atlas"}
			target="the name"
			onSubmit={async () => undefined}
			onOpenChange={() => {}}
			{...props}
		>
			<input
				aria-label="Name"
				value={name}
				onChange={(event) => setName(event.target.value)}
			/>
		</FormDialog>
	);
}

// `close` takes the dialog away, as the page showing it would.
function renderDialog(props: Props = {}) {
	const onSubmit = vi.fn(async (): Promise<unknown> => undefined);
	const onOpenChange = vi.fn<(open: boolean) => void>();
	const onOuterSubmit = vi.fn();
	const queryClient = createQueryClient();
	const page = (open: boolean) => (
		<QueryClientProvider client={queryClient}>
			<UnsavedChangesHarness>
				<form onSubmit={onOuterSubmit}>
					{open && (
						<RenameForm
							onSubmit={onSubmit}
							onOpenChange={onOpenChange}
							{...props}
						/>
					)}
				</form>
			</UnsavedChangesHarness>
			<Toaster />
		</QueryClientProvider>
	);
	const { rerender } = render(page(true));
	return {
		onSubmit,
		onOpenChange,
		onOuterSubmit,
		close: () => rerender(page(false)),
	};
}

const save = () => screen.getByRole("button", { name: "Save" });

describe("FormDialog", () => {
	it("closes once submitted, without submitting the form around it", async () => {
		const { onSubmit, onOpenChange, onOuterSubmit } = renderDialog();
		await userEvent.type(screen.getByLabelText("Name"), "a{Enter}");
		await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onOuterSubmit).not.toHaveBeenCalled();
	});

	it("shows the error of a failure and stays open for another try", async () => {
		const onSubmit = vi
			.fn<() => Promise<unknown>>()
			.mockRejectedValueOnce(new Error("Disk full"))
			.mockResolvedValueOnce(undefined);
		const { onOpenChange } = renderDialog({ onSubmit, invalid: true });
		await userEvent.click(save());
		await expectSubmitError(screen, "Disk full");
		// In place of the note on the fields.
		expect(screen.queryByText("Fix the highlighted fields first.")).toBeNull();
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(shownToasts()).toEqual([]);

		await userEvent.click(save());
		await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("leaves the error to the caller without a failureTitle", async () => {
		const onSubmit = vi.fn(() => Promise.reject(new Error("Disk full")));
		const { onOpenChange } = renderDialog({ onSubmit, failureTitle: null });
		await userEvent.click(save());
		await waitFor(() => expect(save()).toBeEnabled());
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("Disk full")).toBeNull();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("stays open when nothing was submitted", async () => {
		const onSubmit = vi.fn(async () => false);
		const { onOpenChange } = renderDialog({ onSubmit, invalid: true });
		await userEvent.click(save());
		await waitFor(() => expect(save()).toBeEnabled());
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(screen.getByText("Fix the highlighted fields first.")).toHaveClass(
			"text-sm",
			"text-destructive",
		);
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("submits once while the submission is pending", async () => {
		const response = deferred();
		const onSubmit = vi.fn(() => response.promise);
		const { onOpenChange } = renderDialog({ onSubmit });
		const form = save().closest("form");
		if (form === null) throw new Error("No form");
		fireEvent.submit(form);
		fireEvent.submit(form);
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(save()).toBeDisabled();
		response.resolve();
		await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
	});

	it("does not close again when the response arrives after it is gone", async () => {
		const response = deferred();
		const { onOpenChange, close } = renderDialog({
			onSubmit: () => response.promise,
		});
		await userEvent.click(save());
		close();
		response.resolve();
		// Lets what waits for the response run.
		await new Promise((resolve) => setTimeout(resolve));
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	describe("a failure after it is gone", () => {
		async function failOnceClosed(failureTitle: string | null) {
			const response = deferred();
			const { onOpenChange, close } = renderDialog({
				failureTitle,
				onSubmit: async () => {
					await response.promise;
					throw new Error("Disk full");
				},
			});
			await userEvent.click(save());
			close();
			response.resolve();
			// Lets what waits for the response run.
			await new Promise((resolve) => setTimeout(resolve));
			expect(onOpenChange).not.toHaveBeenCalled();
		}

		it("is told in a toast", async () => {
			await failOnceClosed(FAILURE_TITLE);
			await waitFor(() =>
				expect(shownToasts()).toEqual([[FAILURE_TITLE, "Disk full"]]),
			);
		});

		it("is left to the caller without a failureTitle", async () => {
			const error = vi.spyOn(toast, "error");
			await failOnceClosed(null);
			expect(error).not.toHaveBeenCalled();
			error.mockRestore();
		});
	});

	describe("closed by hand", () => {
		const input = () => screen.getByLabelText("Name");
		const expectNoQuestion = () =>
			expect(
				screen.queryByRole("dialog", { name: UNSAVED_QUESTION }),
			).toBeNull();
		const click = (name: string) =>
			userEvent.click(screen.getByRole("button", { name }));

		const ways = [
			{ way: "Cancel", close: () => click("Cancel") },
			{ way: "the close button", close: () => click("Close") },
			{ way: "Escape", close: () => userEvent.keyboard("{Escape}") },
		];

		it.each(ways)(
			"closes at once with $way when nothing changed",
			async ({ close }) => {
				const { onOpenChange } = renderDialog();
				await close();
				expect(onOpenChange.mock.calls).toEqual([[false]]);
				expectNoQuestion();
			},
		);

		it.each(ways)(
			"asks with $way before a change is lost",
			async ({ close }) => {
				const { onOpenChange } = renderDialog();
				await userEvent.type(input(), "!");
				await close();
				expect(
					screen.getByRole("dialog", { name: UNSAVED_QUESTION }),
				).toHaveTextContent("Your changes to the name have not been saved.");
				await answerUnsaved("Keep editing");
				expect(onOpenChange).not.toHaveBeenCalled();
				expect(input()).toHaveValue("Atlas!");
				await waitFor(() => expect(input()).toHaveFocus());

				await close();
				await answerUnsaved("Discard changes");
				expect(onOpenChange.mock.calls).toEqual([[false]]);
			},
		);

		it("closes only the question with Escape in it", async () => {
			const { onOpenChange } = renderDialog();
			await userEvent.type(input(), "!");
			await userEvent.keyboard("{Escape}");
			await userEvent.keyboard("{Escape}");
			expectNoQuestion();
			expect(onOpenChange).not.toHaveBeenCalled();
		});

		it("does not ask once the change is put back", async () => {
			const { onOpenChange } = renderDialog();
			await userEvent.type(input(), "!{Backspace}");
			await click("Cancel");
			expect(onOpenChange.mock.calls).toEqual([[false]]);
			expectNoQuestion();
		});

		it("does not ask when a change was submitted", async () => {
			const { onOpenChange } = renderDialog();
			await userEvent.type(input(), "!{Enter}");
			await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
			expectNoQuestion();
		});

		it("does not ask while a change is being submitted", async () => {
			const response = deferred();
			const { onOpenChange } = renderDialog({
				onSubmit: () => response.promise,
			});
			await userEvent.type(input(), "!{Enter}");
			await click("Cancel");
			expect(onOpenChange.mock.calls).toEqual([[false]]);
			expectNoQuestion();
			response.resolve();
		});

		it.each([
			{
				outcome: "a failure",
				onSubmit: () => Promise.reject(new Error("Disk full")),
			},
			{ outcome: "nothing was submitted", onSubmit: async () => false },
		])("asks again after $outcome", async ({ onSubmit }) => {
			const { onOpenChange } = renderDialog({ onSubmit });
			await userEvent.type(input(), "!{Enter}");
			await waitFor(() => expect(save()).toBeEnabled());
			await click("Cancel");
			await answerUnsaved("Keep editing");
			expect(onOpenChange).not.toHaveBeenCalled();
		});
	});

	it("does not submit with submitDisabled", () => {
		const { onSubmit } = renderDialog({ submitDisabled: true });
		expect(save()).toBeDisabled();
		const form = save().closest("form");
		if (form === null) throw new Error("No form");
		fireEvent.submit(form);
		expect(onSubmit).not.toHaveBeenCalled();
	});
});
