import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../api/query-client.ts";
import { deferred, shownToasts } from "../../test-utils.tsx";
import { Toaster } from "../ui/sonner.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";

// `close` takes the dialog away, as the page showing it would.
function renderDialog(onConfirm: () => Promise<unknown>) {
	const onOpenChange = vi.fn<(open: boolean) => void>();
	const queryClient = createQueryClient();
	const page = (open: boolean) => (
		<QueryClientProvider client={queryClient}>
			{open && (
				<ConfirmDialog
					title={'Delete "Atlas"?'}
					description="It is gone for good."
					confirmLabel="Delete"
					failureTitle={'Could not delete the project "Atlas"'}
					onConfirm={onConfirm}
					onOpenChange={onOpenChange}
				/>
			)}
			<Toaster />
		</QueryClientProvider>
	);
	const { rerender } = render(page(true));
	return { onOpenChange, close: () => rerender(page(false)) };
}

const confirm = () =>
	userEvent.click(screen.getByRole("button", { name: "Delete" }));

describe("ConfirmDialog", () => {
	afterEach(() => {
		toast.dismiss();
	});

	it("closes once confirmed", async () => {
		const { onOpenChange } = renderDialog(async () => undefined);
		await confirm();
		await waitFor(() => expect(onOpenChange.mock.calls).toEqual([[false]]));
		expect(shownToasts()).toEqual([]);
	});

	it("shows a failure in itself only while open", async () => {
		const { onOpenChange } = renderDialog(() =>
			Promise.reject(new Error("Disk full")),
		);
		await confirm();
		expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(shownToasts()).toEqual([]);
	});

	it("tells of a failure in a toast once closed", async () => {
		const response = deferred();
		const { onOpenChange, close } = renderDialog(async () => {
			await response.promise;
			throw new Error("Disk full");
		});
		await confirm();
		close();
		response.resolve();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not delete the project "Atlas"', "Disk full"],
			]),
		);
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});
