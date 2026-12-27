import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../api/query-client.ts";
import { deferred } from "../../test-utils.tsx";
import { FormDialog } from "./form-dialog.tsx";

type Props = Partial<ComponentProps<typeof FormDialog>>;

function renderDialog(props: Props = {}) {
	const onSubmit = vi.fn(async (): Promise<unknown> => undefined);
	const onOpenChange = vi.fn<(open: boolean) => void>();
	const onOuterSubmit = vi.fn();
	const { unmount } = render(
		<QueryClientProvider client={createQueryClient()}>
			<form onSubmit={onOuterSubmit}>
				<FormDialog
					title="Rename"
					description="Give it a name."
					submitLabel="Save"
					onSubmit={onSubmit}
					onOpenChange={onOpenChange}
					{...props}
				>
					<input aria-label="Name" />
				</FormDialog>
			</form>
		</QueryClientProvider>,
	);
	return { onSubmit, onOpenChange, onOuterSubmit, unmount };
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
		expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
		expect(onOpenChange).not.toHaveBeenCalled();

		await userEvent.click(save());
		await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("leaves the error to the caller with showError={false}", async () => {
		const onSubmit = vi.fn(() => Promise.reject(new Error("Disk full")));
		const { onOpenChange } = renderDialog({ onSubmit, showError: false });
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
		expect(
			screen.getByText("Fix the highlighted fields first."),
		).toBeInTheDocument();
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
		const { onOpenChange, unmount } = renderDialog({
			onSubmit: () => response.promise,
		});
		await userEvent.click(save());
		unmount();
		response.resolve();
		// Lets what waits for the response run.
		await new Promise((resolve) => setTimeout(resolve));
		expect(onOpenChange).not.toHaveBeenCalled();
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
