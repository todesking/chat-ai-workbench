import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appEvents, mockApi, Reply, renderApp } from "../../test-utils.tsx";

vi.mock("../../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

function project(id: string, name: string) {
	return {
		id,
		name,
		presetId: null,
		instructions: null,
		createdAt: 1,
		updatedAt: 1,
		lastActivityAt: 1,
		deletedAt: null,
		documentCount: 0,
		conversationCount: 0,
	};
}

const conversation = {
	id: "c1",
	title: "In a project",
	createdAt: 1,
	updatedAt: 1,
	deletedAt: null,
	running: false,
	unseenResult: null,
	activeLeafId: null,
	defaultSettings: null,
	projectId: "pr2",
	messages: [],
};

function projectsSection() {
	return screen.getByRole("region", { name: "Projects" });
}

describe("SidebarProjects", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		localStorage.clear();
	});

	it("lists the projects in the order of the API", async () => {
		let items = [project("pr1", "Beta"), project("pr2", "Alpha")];
		mockApi([["GET", /^\/api\/projects$/, () => ({ items })]]);
		await renderApp("/settings/general");
		const section = projectsSection();
		const names = async () =>
			(await within(section).findAllByRole("link")).map((l) => l.textContent);
		expect(await names()).toEqual(["Beta", "Alpha"]);
		expect(within(section).getByRole("link", { name: "Beta" })).toHaveAttribute(
			"href",
			"/p/pr1",
		);

		// A conversation's activity may change the order.
		items = [project("pr2", "Alpha"), project("pr1", "Beta")];
		appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
		await waitFor(async () => expect(await names()).toEqual(["Alpha", "Beta"]));
	});

	it("fetches the list again on a project event", async () => {
		let items = [project("pr1", "Beta")];
		mockApi([["GET", /^\/api\/projects$/, () => ({ items })]]);
		await renderApp("/settings/general");
		await within(projectsSection()).findByRole("link", { name: "Beta" });
		items = [project("pr1", "Renamed")];
		appEvents().onEvent({ type: "project", projectId: "pr1" });
		expect(
			await within(projectsSection()).findByRole("link", { name: "Renamed" }),
		).toBeInTheDocument();
	});

	it("creates a project and opens it", async () => {
		const created = project("pr9", "New one");
		const api = mockApi([
			[
				"POST",
				/^\/api\/projects$/,
				({ body }) =>
					(body as { name: string }).name === "Taken"
						? new Reply(400, {
								error: { code: "bad_request", message: "Not this one" },
							})
						: created,
			],
			["GET", /^\/api\/projects\/pr9$/, () => created],
		]);
		const { router } = await renderApp("/settings/general");
		const user = userEvent.setup();
		await user.click(
			within(projectsSection()).getByRole("button", { name: "New project" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: "New project" }),
		);
		await user.click(dialog.getByRole("button", { name: "Create" }));
		expect(dialog.getByText("Required")).toBeInTheDocument();

		await user.type(dialog.getByRole("textbox", { name: "Name" }), "Taken");
		await user.click(dialog.getByRole("button", { name: "Create" }));
		expect(await dialog.findByRole("alert")).toHaveTextContent("Not this one");

		const name = dialog.getByRole("textbox", { name: "Name" });
		await user.clear(name);
		await user.type(name, "  New one {Enter}");
		await waitFor(() => expect(router.state.location.pathname).toBe("/p/pr9"));
		expect(
			await screen.findByRole("heading", { name: "New one" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(
			api.requests.filter((r) => r.method === "POST").map((r) => r.body),
		).toEqual([{ name: "Taken" }, { name: "New one" }]);
	});

	it("keeps the section folded across reloads", async () => {
		mockApi([
			["GET", /^\/api\/projects$/, () => ({ items: [project("pr1", "Beta")] })],
		]);
		const first = await renderApp("/settings/general");
		const user = userEvent.setup();
		await within(projectsSection()).findByRole("link", { name: "Beta" });
		const toggle = within(projectsSection()).getByRole("button", {
			name: "Projects",
		});
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(
			within(projectsSection()).queryByRole("link", { name: "Beta" }),
		).not.toBeInTheDocument();
		first.unmount();

		const second = await renderApp("/settings/general");
		const again = within(projectsSection()).getByRole("button", {
			name: "Projects",
		});
		expect(again).toHaveAttribute("aria-expanded", "false");
		expect(
			within(projectsSection()).queryByRole("link", { name: "Beta" }),
		).not.toBeInTheDocument();
		await user.click(again);
		expect(
			await within(projectsSection()).findByRole("link", { name: "Beta" }),
		).toBeInTheDocument();
		second.unmount();

		await renderApp("/settings/general");
		expect(
			within(projectsSection()).getByRole("button", { name: "Projects" }),
		).toHaveAttribute("aria-expanded", "true");
	});

	it("does not highlight the heading while the section is open", async () => {
		mockApi([["GET", /^\/api\/projects$/, () => ({ items: [] })]]);
		await renderApp("/settings/general");
		const toggle = within(projectsSection()).getByRole("button", {
			name: "Projects",
		});
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(toggle).toHaveClass("aria-expanded:not-hover:bg-transparent");
	});

	it("marks the open project, also while one of its conversations is open", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/projects$/,
				() => ({ items: [project("pr1", "Beta"), project("pr2", "Alpha")] }),
			],
			["GET", /^\/api\/projects\/pr1$/, () => project("pr1", "Beta")],
			["GET", /^\/api\/projects\/pr2$/, () => project("pr2", "Alpha")],
			["GET", /^\/api\/conversations\/c1$/, () => conversation],
		]);
		const { router } = await renderApp("/p/pr1");
		const link = (name: string) =>
			within(projectsSection()).getByRole("link", { name });
		await within(projectsSection()).findByRole("link", { name: "Beta" });
		expect(link("Beta")).toHaveAttribute("aria-current");
		expect(link("Alpha")).not.toHaveAttribute("aria-current");

		await router.navigate({
			to: "/c/$conversationId",
			params: { conversationId: "c1" },
		});
		await waitFor(() =>
			expect(link("Alpha")).toHaveAttribute("aria-current", "location"),
		);
		expect(link("Beta")).not.toHaveAttribute("aria-current");

		await router.navigate({ to: "/settings/general" });
		await waitFor(() =>
			expect(link("Alpha")).not.toHaveAttribute("aria-current"),
		);
	});
});
