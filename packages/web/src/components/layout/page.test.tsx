import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp } from "../../test-utils.tsx";

vi.mock("../../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

describe("Page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows its title in the browser tab until another page opens", async () => {
		mockApi();
		const { router } = await renderApp("/settings/general");
		expect(
			await screen.findByRole("heading", { name: "General" }),
		).toBeInTheDocument();
		expect(document.title).toBe("General - Chat AI Workbench");

		await act(() => router.navigate({ to: "/settings/trash" }));
		expect(
			await screen.findByRole("heading", { name: "Trash" }),
		).toBeInTheDocument();
		expect(document.title).toBe("Trash - Chat AI Workbench");

		await act(() => router.navigate({ to: "/" }));
		await waitFor(() => expect(document.title).toBe("Chat AI Workbench"));
	});

	it("titles the page that does not exist", async () => {
		mockApi();
		await renderApp("/no-such-page");
		expect(
			await screen.findByRole("heading", { name: "Not found" }),
		).toBeInTheDocument();
		expect(document.title).toBe("Not found - Chat AI Workbench");
	});
});
