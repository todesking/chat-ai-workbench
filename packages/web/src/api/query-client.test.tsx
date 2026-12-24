import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Toaster } from "../components/ui/sonner.tsx";
import { ApiError } from "./client.ts";
import { createQueryClient } from "./query-client.ts";

function runFailingMutation(
	message: string,
	meta?: { suppressErrorToast?: boolean },
) {
	const queryClient = createQueryClient();
	const mutation = queryClient.getMutationCache().build(queryClient, {
		mutationFn: async () => {
			throw new ApiError(409, "config_invalid", message);
		},
		meta,
	});
	return mutation.execute(undefined).catch(() => {});
}

describe("createQueryClient", () => {
	it("shows mutation errors as toasts", async () => {
		render(<Toaster />);
		await runFailingMutation("config.json is invalid");
		expect(
			await screen.findByText("config.json is invalid"),
		).toBeInTheDocument();
	});

	it("lets a mutation opt out of the error toast", async () => {
		render(<Toaster />);
		await runFailingMutation("handled elsewhere", { suppressErrorToast: true });
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(screen.queryByText("handled elsewhere")).toBeNull();
	});

	it("does not retry client errors", () => {
		const retry = createQueryClient().getDefaultOptions().queries?.retry;
		expect(typeof retry).toBe("function");
		if (typeof retry !== "function") return;
		expect(retry(0, new ApiError(404, "not_found", "x"))).toBe(false);
		expect(retry(0, new ApiError(503, "http_error", "x"))).toBe(true);
		expect(retry(2, new ApiError(503, "http_error", "x"))).toBe(false);
	});
});
