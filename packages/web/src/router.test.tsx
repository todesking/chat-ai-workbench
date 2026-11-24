import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "./lib/query.ts";
import { createAppRouter, validateConversationSearch } from "./router.tsx";

async function renderAt(path: string) {
	const queryClient = createQueryClient();
	const router = createAppRouter(queryClient, {
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await router.load();
	return router;
}

describe("router", () => {
	beforeEach(() => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ status: "ok" })),
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("renders the layout with the sidebar", async () => {
		await renderAt("/");
		expect(
			await screen.findByRole("heading", { name: "New chat" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: /New chat/ })).toHaveAttribute(
			"href",
			"/",
		);
		expect(
			screen.getByRole("region", { name: "Conversations" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Providers" })).toHaveAttribute(
			"href",
			"/settings/providers",
		);
		expect(await screen.findByText("Server connected")).toBeInTheDocument();
	});

	it("passes the conversation id and message search param", async () => {
		await renderAt("/c/abc?m=msg-1");
		expect(
			await screen.findByText("Conversation abc (message msg-1)"),
		).toBeInTheDocument();
	});

	it.each([
		["/settings/providers", "Providers"],
		["/settings/presets", "Presets"],
		["/settings/trash", "Trash"],
	])("renders %s", async (path, title) => {
		await renderAt(path);
		expect(
			await screen.findByRole("heading", { name: title }),
		).toBeInTheDocument();
	});

	it("redirects /settings to the providers page", async () => {
		const router = await renderAt("/settings");
		expect(
			await screen.findByRole("heading", { name: "Providers" }),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/settings/providers");
	});

	it("shows a not found page", async () => {
		await renderAt("/nope");
		expect(
			await screen.findByRole("heading", { name: "Not found" }),
		).toBeInTheDocument();
	});
});

describe("validateConversationSearch", () => {
	it("keeps only a non-empty m", () => {
		expect(validateConversationSearch({ m: "x", other: 1 })).toEqual({
			m: "x",
		});
		expect(validateConversationSearch({ m: 12 })).toEqual({ m: "12" });
		expect(validateConversationSearch({ m: "" })).toEqual({});
		expect(validateConversationSearch({})).toEqual({});
	});
});
