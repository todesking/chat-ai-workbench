import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp } from "./test-utils.tsx";

async function renderAt(path: string) {
	return (await renderApp(path)).router;
}

describe("router", () => {
	beforeEach(() => {
		mockApi();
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
		const pages = within(screen.getByRole("navigation", { name: "Pages" }));
		expect(
			pages
				.getAllByRole("link")
				.map((link) => [link.textContent, link.getAttribute("href")]),
		).toEqual([
			["Generations", "/generations"],
			["Settings", "/settings"],
			["Trash", "/trash"],
		]);
		expect(await screen.findByText("Server connected")).toBeInTheDocument();
	});

	it("marks Settings as the current place on every settings page", async () => {
		await renderAt("/settings/tools");
		expect(
			await screen.findByRole("heading", { level: 1, name: "Tools" }),
		).toBeInTheDocument();
		const pages = within(screen.getByRole("navigation", { name: "Pages" }));
		expect(pages.getByRole("link", { name: "Settings" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		expect(pages.getByRole("link", { name: "Settings" })).toHaveClass(
			"bg-sidebar-accent",
		);
		expect(
			pages.getByRole("link", { name: "Generations" }),
		).not.toHaveAttribute("aria-current");
		expect(pages.getByRole("link", { name: "Trash" })).not.toHaveAttribute(
			"aria-current",
		);
	});

	it("loads the conversation route", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/conversations\/abc$/,
				() => ({
					id: "abc",
					title: "Loaded lazily",
					createdAt: 1,
					updatedAt: 1,
					deletedAt: null,
					running: false,
					unseenResult: null,
					activeLeafId: null,
					defaultSettings: null,
					messages: [],
				}),
			],
		]);
		await renderAt("/c/abc?m=msg-1");
		expect(
			await screen.findByRole("heading", { name: "Loaded lazily" }),
		).toBeInTheDocument();
	});

	it.each([
		["/settings/providers", "Providers"],
		["/settings/presets", "Presets"],
		["/trash", "Trash"],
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

	it("redirects the old trash path to /trash", async () => {
		const router = await renderAt("/settings/trash");
		expect(
			await screen.findByRole("heading", { name: "Trash" }),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/trash");
	});

	it("shows a not found page", async () => {
		await renderAt("/nope");
		expect(
			await screen.findByRole("heading", { name: "Not found" }),
		).toBeInTheDocument();
	});
});
