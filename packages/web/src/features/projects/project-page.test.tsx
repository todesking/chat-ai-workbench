import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../api/types.ts";
import { conversation, message, project } from "../../test-fixtures.ts";
import {
	type ApiRoute,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const research = (overrides: Partial<Project> = {}) =>
	project("pr1", { name: "Research", ...overrides });

const userMessage = message.user("u1", {
	conversationId: "new1",
	text: "Hello",
});

const presets = [
	{ id: "p1", name: "Default", settings: { provider: "p", model: "m" } },
	{ id: "p2", name: "Writer", settings: { provider: "p", model: "w" } },
];

const presetRoutes: ApiRoute[] = [
	[
		"GET",
		/^\/api\/config\/app$/,
		() => ({
			defaultPresetId: "p1",
			titleGeneration: null,
			ui: { submitKey: "mod+enter" },
		}),
	],
	["GET", /^\/api\/presets$/, () => presets],
	["GET", /^\/api\/providers$/, () => []],
	["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
];

describe("ProjectPage", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("starts a conversation in the project from its preset", async () => {
		const api = mockApi([
			...presetRoutes,
			["GET", /^\/api\/projects\/pr1$/, () => research({ presetId: "p2" })],
			[
				"POST",
				/^\/api\/conversations$/,
				() =>
					conversation.withoutMessages("new1", {
						title: null,
						projectId: "pr1",
					}),
			],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({ messages: [userMessage], generation: null }),
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() =>
					conversation.detail("new1", {
						title: null,
						projectId: "pr1",
						messages: [userMessage],
					}),
			],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("heading", { name: "Research" }),
		).toBeInTheDocument();
		expect(document.title).toContain("Research");
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Writer");
		await user.type(
			screen.getByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		const create = api.requests.find(
			(r) => r.method === "POST" && r.path === "/api/conversations",
		);
		expect(create?.body).toEqual({ projectId: "pr1" });
	});

	it("tells when the project's preset does not exist", async () => {
		mockApi([
			...presetRoutes,
			["GET", /^\/api\/projects\/pr1$/, () => research({ presetId: "gone" })],
		]);
		await renderApp("/p/pr1");
		expect(
			await screen.findByText("The project's preset does not exist"),
		).toBeInTheDocument();
	});

	it("lists the project's conversations and loads more", async () => {
		const api = mockApi([
			["GET", /^\/api\/projects\/pr1$/, () => research()],
			[
				"GET",
				/^\/api\/conversations$/,
				({ url }) => {
					if (url.searchParams.get("projectId") !== "pr1") {
						return { items: [], nextCursor: null };
					}
					return url.searchParams.get("cursor") === "next"
						? {
								items: [
									conversation.summary("c2", {
										title: "Second",
										projectId: "pr1",
									}),
								],
								nextCursor: null,
							}
						: {
								items: [
									conversation.summary("c1", {
										title: "First",
										projectId: "pr1",
									}),
								],
								nextCursor: "next",
							};
				},
			],
		]);
		await renderApp("/p/pr1");
		const user = userEvent.setup();
		const list = await screen.findByRole("list", {
			name: "Project conversations",
		});
		expect(
			await within(list).findByRole("link", { name: /First/ }),
		).toHaveAttribute("href", "/c/c1");
		await user.click(screen.getByRole("button", { name: "Load more" }));
		expect(
			await within(list).findByRole("link", { name: /Second/ }),
		).toBeInTheDocument();
		expect(
			api.requests
				.filter((r) => r.url.searchParams.get("projectId") === "pr1")
				.map((r) => r.url.searchParams.get("cursor")),
		).toEqual([null, "next"]);
	});

	it("keeps the chosen tab in the URL", async () => {
		mockApi([
			["GET", /^\/api\/projects\/pr1$/, () => research()],
			["GET", /^\/api\/projects\/pr1\/documents$/, () => ({ items: [] })],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("tab", { name: "Chats", selected: true }),
		).toBeInTheDocument();
		await user.click(screen.getByRole("tab", { name: "Documents" }));
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ tab: "documents" }),
		);
		expect(
			await screen.findByRole("tab", { name: "Documents", selected: true }),
		).toBeInTheDocument();
		await user.click(screen.getByRole("tab", { name: "Chats" }));
		await waitFor(() => expect(router.state.location.search).toEqual({}));
	});

	it("saves the settings", async () => {
		let current = research({ instructions: "Be brief." });
		const api = mockApi([
			...presetRoutes,
			["GET", /^\/api\/projects\/pr1$/, () => current],
			[
				"PATCH",
				/^\/api\/projects\/pr1$/,
				() => {
					current = research({
						name: "Renamed",
						presetId: "p2",
						instructions: "Answer in English.",
					});
					return current;
				},
			],
		]);
		await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(await screen.findByRole("button", { name: "Settings" }));
		const dialog = within(
			await screen.findByRole("dialog", { name: "Project settings" }),
		);
		const name = dialog.getByRole("textbox", { name: "Name" });
		await user.clear(name);
		await user.click(dialog.getByRole("button", { name: "Save" }));
		expect(dialog.getByText("Required")).toBeInTheDocument();

		await user.type(name, "Renamed");
		await user.click(dialog.getByRole("combobox", { name: "Preset" }));
		await user.click(await screen.findByRole("option", { name: "Writer" }));
		const instructions = dialog.getByRole("textbox", { name: "Instructions" });
		expect(instructions).toHaveValue("Be brief.");
		await user.clear(instructions);
		await user.type(instructions, "Answer in English.");
		await user.click(dialog.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByRole("heading", { name: "Renamed" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
			name: "Renamed",
			presetId: "p2",
			instructions: "Answer in English.",
		});
	});

	it("puts the preset back to the default and clears the instructions", async () => {
		const api = mockApi([
			...presetRoutes,
			[
				"GET",
				/^\/api\/projects\/pr1$/,
				() => research({ presetId: "p2", instructions: "Be brief." }),
			],
			["PATCH", /^\/api\/projects\/pr1$/, () => research()],
		]);
		await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(await screen.findByRole("button", { name: "Settings" }));
		const dialog = within(await screen.findByRole("dialog"));
		await user.click(dialog.getByRole("combobox", { name: "Preset" }));
		await user.click(
			await screen.findByRole("option", { name: "Default preset" }),
		);
		await user.clear(dialog.getByRole("textbox", { name: "Instructions" }));
		await user.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
				name: "Research",
				presetId: null,
				instructions: null,
			}),
		);
	});

	it("moves the project to the trash after confirming and goes home", async () => {
		const api = mockApi([
			[
				"GET",
				/^\/api\/projects\/pr1$/,
				() => research({ conversationCount: 3 }),
			],
			["DELETE", /^\/api\/projects\/pr1$/, () => undefined],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Delete project" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: 'Delete "Research"?' }),
		);
		expect(dialog.getByText(/moved to the trash/)).toHaveTextContent(
			"The project is moved to the trash with its documents and 3 conversations. You can restore it from the trash.",
		);
		await user.click(dialog.getByRole("button", { name: "Cancel" }));
		expect(api.requests.some((r) => r.method === "DELETE")).toBe(false);

		await user.click(screen.getByRole("button", { name: "Project actions" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Delete project" }),
		);
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Delete project",
			}),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/"));
		expect(api.requests.filter((r) => r.method === "DELETE")).toHaveLength(1);
		expect(
			await screen.findByText('Project "Research" moved to the trash'),
		).toBeInTheDocument();
	});

	it("shows a failed deletion in the dialog", async () => {
		mockApi([
			["GET", /^\/api\/projects\/pr1$/, () => research()],
			[
				"DELETE",
				/^\/api\/projects\/pr1$/,
				() => new Reply(500, { error: { code: "internal", message: "Oops" } }),
			],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Delete project" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		await user.click(dialog.getByRole("button", { name: "Delete project" }));
		expect(await dialog.findByRole("alert")).toHaveTextContent("Oops");
		expect(router.state.location.pathname).toBe("/p/pr1");
	});

	it("fetches the project again on its event", async () => {
		let name = "Research";
		mockApi([["GET", /^\/api\/projects\/pr1$/, () => research({ name })]]);
		await renderApp("/p/pr1");
		expect(
			await screen.findByRole("heading", { name: "Research" }),
		).toBeInTheDocument();
		name = "Renamed elsewhere";
		appEvents().onEvent({ type: "project", projectId: "pr1" });
		expect(
			await screen.findByRole("heading", { name: "Renamed elsewhere" }),
		).toBeInTheDocument();
	});

	it("counts the conversations anew on a conversation's event", async () => {
		let conversationCount = 3;
		mockApi([
			[
				"GET",
				/^\/api\/projects\/pr1$/,
				() => research({ conversationCount }),
			],
		]);
		await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "Delete project" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: 'Delete "Research"?' }),
		);
		expect(dialog.getByText(/moved to the trash/)).toHaveTextContent(
			"3 conversations",
		);
		conversationCount = 2;
		appEvents().onEvent({ type: "conversation", id: "c1", detail: false });
		await waitFor(() =>
			expect(dialog.getByText(/moved to the trash/)).toHaveTextContent(
				"2 conversations",
			),
		);
	});

	describe("in the trash", () => {
		it("shows only that it is in the trash and restores it", async () => {
			let current = research({ deletedAt: 5, conversationCount: 1 });
			const api = mockApi([
				...presetRoutes,
				["GET", /^\/api\/projects\/pr1$/, () => current],
				["GET", /^\/api\/projects\/pr1\/documents$/, () => ({ items: [] })],
				[
					"POST",
					/^\/api\/projects\/pr1\/restore$/,
					() => {
						current = research({ conversationCount: 1 });
						return current;
					},
				],
			]);
			await renderApp("/p/pr1");
			const user = userEvent.setup();
			expect(
				await screen.findByRole("heading", { name: "Research" }),
			).toBeInTheDocument();
			expect(
				screen.getByText(/This project is in the trash/),
			).toHaveTextContent(/with its documents and 1 conversation\./);
			expect(screen.getByRole("link", { name: "trash" })).toHaveAttribute(
				"href",
				"/trash",
			);
			expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
			expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
			expect(
				screen.queryByRole("button", { name: "Project actions" }),
			).toBeNull();
			expect(screen.queryByRole("tab")).toBeNull();
			expect(
				api.requests.some((r) => r.url.searchParams.has("projectId")),
			).toBe(false);

			await user.click(screen.getByRole("button", { name: "Restore" }));
			expect(
				await screen.findByRole("textbox", { name: "Message" }),
			).toBeInTheDocument();
			expect(screen.getByRole("tab", { name: "Chats" })).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Project actions" }),
			).toBeInTheDocument();
			expect(
				await screen.findByText('Project "Research" restored'),
			).toBeInTheDocument();
			expect(
				api.requests.filter((r) => r.method === "POST").map((r) => r.path),
			).toEqual(["/api/projects/pr1/restore"]);
		});

		it("shows the normal page when restored elsewhere", async () => {
			let current = research({ deletedAt: 5 });
			mockApi([
				...presetRoutes,
				["GET", /^\/api\/projects\/pr1$/, () => current],
			]);
			await renderApp("/p/pr1");
			expect(
				await screen.findByRole("button", { name: "Restore" }),
			).toBeInTheDocument();
			current = research();
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			expect(
				await screen.findByRole("textbox", { name: "Message" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
		});
	});

	it("tells when the project does not exist", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/projects\/gone$/,
				() =>
					new Reply(404, {
						error: { code: "not_found", message: "Not found" },
					}),
			],
		]);
		await renderApp("/p/gone");
		expect(
			await screen.findByText("This project does not exist."),
		).toBeInTheDocument();
	});
});
