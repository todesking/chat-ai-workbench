import { QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "../components/ui/sonner.tsx";
import { deferred, shownToasts } from "../test-utils.tsx";
import { ApiError } from "./client.ts";
import { queryKeys } from "./queries.ts";
import { createQueryClient } from "./query-client.ts";
import { useAppMutation } from "./use-app-mutation.ts";

type Item = { id: string; name: string };

// Fails once `held` resolves.
function renderFailing({
	failureTitle,
	held,
	onError,
}: {
	failureTitle: ((item: Item) => string | null) | null;
	held?: Promise<void>;
	onError?: (error: ApiError, item: Item) => void;
}) {
	const queryClient = createQueryClient();
	const mutation = renderHook(
		() =>
			useAppMutation({
				failureTitle,
				mutationFn: async (_item: Item) => {
					await held;
					throw new ApiError(409, "config_invalid", "config.json is invalid");
				},
				onError,
			}),
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	render(<Toaster />);
	return { ...mutation, queryClient };
}

const failureTitle = ({ name }: Item) => `Could not save "${name}"`;

describe("useAppMutation", () => {
	afterEach(() => {
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("tells of a failure, named by the variables, once", async () => {
		const onError = vi.fn();
		const { result } = renderFailing({ failureTitle, onError });
		result.current.mutate({ id: "a", name: "Atlas" });
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not save "Atlas"', "config.json is invalid"],
			]),
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onError.mock.calls[0]?.[1]).toEqual({ id: "a", name: "Atlas" });
	});

	it("tells of a failure after the component is gone", async () => {
		const held = deferred();
		const { result, unmount } = renderFailing({
			failureTitle,
			held: held.promise,
		});
		result.current.mutate({ id: "a", name: "Atlas" });
		unmount();
		held.resolve();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not save "Atlas"', "config.json is invalid"],
			]),
		);
	});

	it("tells of every failure when several run at once", async () => {
		const held = deferred();
		const { result } = renderFailing({ failureTitle, held: held.promise });
		result.current.mutate({ id: "a", name: "Atlas" });
		result.current.mutate({ id: "b", name: "Borneo" });
		held.resolve();
		await waitFor(() =>
			expect(
				shownToasts()
					.map(([title]) => title)
					.toSorted(),
			).toEqual(['Could not save "Atlas"', 'Could not save "Borneo"']),
		);
	});

	it.each([
		{ told: "in a toast", failureTitle },
		{ told: "by the caller", failureTitle: null },
	])(
		"refreshes the status of config.json after a failure told $told",
		async ({ failureTitle }) => {
			const onError = vi.fn();
			const { result, queryClient } = renderFailing({ failureTitle, onError });
			queryClient.setQueryData(queryKeys.configStatus, {
				configPath: "/data/config.json",
				error: null,
			});
			result.current.mutate({ id: "a", name: "Atlas" });
			await waitFor(() => expect(onError).toHaveBeenCalledOnce());
			expect(
				queryClient.getQueryState(queryKeys.configStatus)?.isInvalidated,
			).toBe(true);
		},
	);

	it.each([
		{ title: "null", failureTitle: null },
		{ title: "a function giving null", failureTitle: () => null },
	])(
		"leaves telling of a failure to the caller with $title",
		async ({ failureTitle }) => {
			const onError = vi.fn();
			const { result } = renderFailing({ failureTitle, onError });
			result.current.mutate({ id: "a", name: "Atlas" });
			await waitFor(() => expect(onError).toHaveBeenCalledOnce());
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(shownToasts()).toEqual([]);
		},
	);

	it("does not compile without a title, or without what it names", () => {
		const mutationFn = async (_item: { id: string }) => {};
		const check = () => {
			// @ts-expect-error: neither a title nor null.
			useAppMutation({ mutationFn });
			const { mutate } = useAppMutation({ mutationFn, failureTitle });
			// @ts-expect-error: no name.
			mutate({ id: "a" });
		};
		expect(check).toBeTypeOf("function");
	});
});
