import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../api/types.ts";
import { conversation, message, project } from "../../test-fixtures.ts";
import {
	type ApiRoute,
	appEvents,
	deferred,
	menuItemVariants,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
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
		// Else the next test's page shows them.
		toast.dismiss();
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
		await user.click(screen.getByRole("tab", { name: "System Prompt" }));
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ tab: "system-prompt" }),
		);
		expect(
			await screen.findByRole("textbox", { name: "Instructions" }),
		).toBeInTheDocument();
		await user.click(screen.getByRole("tab", { name: "Chats" }));
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(screen.queryByRole("textbox", { name: "Instructions" })).toBeNull();
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"Chats",
			"Documents",
			"System Prompt",
		]);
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
						instructions: "Be brief.",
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
		expect(dialog.getAllByRole("textbox")).toEqual([name]);
		await user.click(dialog.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByRole("heading", { name: "Renamed" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
			name: "Renamed",
			presetId: "p2",
		});
	});

	it("tells of a failure to save the settings after the page was left", async () => {
		const held = deferred();
		mockApi([
			...presetRoutes,
			["GET", /^\/api\/projects\/pr1$/, () => research()],
			[
				"PATCH",
				/^\/api\/projects\/pr1$/,
				async () => {
					await held.promise;
					return new Reply(500, {
						error: { code: "internal", message: "Disk full" },
					});
				},
			],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(await screen.findByRole("button", { name: "Settings" }));
		await user.type(
			within(
				await screen.findByRole("dialog", { name: "Project settings" }),
			).getByRole("textbox", { name: "Name" }),
			"x{Enter}",
		);
		await router.navigate({ to: "/settings/general" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		held.resolve();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not save the settings of the project "Research"', "Disk full"],
			]),
		);
	});

	it("puts the preset back to the default", async () => {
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
		await user.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.requests.find((r) => r.method === "PATCH")?.body).toEqual({
				name: "Research",
				presetId: null,
			}),
		);
	});

	it("has a destructive item in its menu that deletes it", async () => {
		mockApi([["GET", /^\/api\/projects\/pr1$/, () => research()]]);
		await renderApp("/p/pr1");
		await userEvent.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		expect(await menuItemVariants()).toEqual([["Delete…", "destructive"]]);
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
		await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
		const dialog = within(
			await screen.findByRole("dialog", { name: 'Delete "Research"?' }),
		);
		expect(dialog.getByText(/moved to the trash/)).toHaveTextContent(
			"The project is moved to the trash with its documents and 3 conversations. You can restore it from the trash.",
		);
		await user.click(dialog.getByRole("button", { name: "Cancel" }));
		expect(api.requests.some((r) => r.method === "DELETE")).toBe(false);

		await user.click(screen.getByRole("button", { name: "Project actions" }));
		await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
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

	it("stays on another project opened before the deletion is done", async () => {
		const held = deferred();
		mockApi([
			["GET", /^\/api\/projects\/pr1$/, () => research()],
			[
				"GET",
				/^\/api\/projects\/pr2$/,
				() => project("pr2", { name: "Garden" }),
			],
			["DELETE", /^\/api\/projects\/pr1$/, () => held.promise],
		]);
		const { router } = await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
		await user.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Delete project",
			}),
		);
		await user.keyboard("{Escape}");
		await router.navigate({
			to: "/p/$projectId",
			params: { projectId: "pr2" },
			search: { tab: "system-prompt" },
		});
		expect(
			await screen.findByRole("heading", { name: "Garden" }),
		).toBeInTheDocument();
		const input = screen.getByRole("textbox", { name: "Instructions" });
		await user.type(input, "Be brief.");
		held.resolve();
		expect(
			await screen.findByText('Project "Research" moved to the trash'),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/p/pr2");
		expect(input).toBeInTheDocument();
		expect(input).toHaveValue("Be brief.");
	});

	describe("System Prompt tab", () => {
		// The project, which a PATCH changes once `saving` resolves.
		function mockProject(
			instructions: string | null,
			{
				routes = [],
				saving,
			}: { routes?: ApiRoute[]; saving?: () => Promise<unknown> } = {},
		) {
			const state: Partial<Project> = { instructions };
			const api = mockApi([
				...presetRoutes,
				["GET", /^\/api\/projects\/pr1$/, () => research(state)],
				[
					"PATCH",
					/^\/api\/projects\/pr1$/,
					async ({ body }) => {
						await saving?.();
						Object.assign(state, body);
						return research(state);
					},
				],
				["DELETE", /^\/api\/projects\/pr1$/, () => undefined],
				[
					"POST",
					/^\/api\/projects\/pr1\/restore$/,
					() => {
						state.deletedAt = null;
						return research(state);
					},
				],
				...routes,
			]);
			const patches = () =>
				api.requests.filter((r) => r.method === "PATCH").map((r) => r.body);
			return { state, api, patches };
		}

		async function openTab() {
			const { router } = await renderApp("/p/pr1?tab=system-prompt");
			const input = await screen.findByRole("textbox", {
				name: "Instructions",
			});
			return { router, input, user: userEvent.setup() };
		}

		const saveButton = () => screen.getByRole("button", { name: "Save" });

		async function answerQuestion(answer: string) {
			const dialog = await screen.findByRole("dialog", {
				name: "Discard unsaved changes?",
			});
			expect(dialog).toHaveTextContent(
				"Your changes to the instructions have not been saved.",
			);
			await userEvent.click(
				within(dialog).getByRole("button", { name: answer }),
			);
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		}

		it("saves only the instructions", async () => {
			const { patches } = mockProject("Be brief.");
			const { input, user } = await openTab();
			expect(
				screen.getByRole("tab", { name: "System Prompt", selected: true }),
			).toBeInTheDocument();
			expect(input).toHaveValue("Be brief.");
			expect(saveButton()).toBeDisabled();

			await user.type(input, "{Enter}Cite. ");
			expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
			await user.click(saveButton());
			await waitFor(() =>
				expect(screen.queryByText("Unsaved changes")).toBeNull(),
			);
			expect(await screen.findByText("Saved")).toBeInTheDocument();
			expect(saveButton()).toBeDisabled();
			expect(input).toHaveValue("Be brief.\nCite. ");
			expect(patches()).toEqual([{ instructions: "Be brief.\nCite. " }]);
		});

		it("saves blank instructions as none", async () => {
			const { patches } = mockProject("Be brief.");
			const { input, user } = await openTab();
			await user.clear(input);
			await user.type(input, " {Enter}");
			await user.click(saveButton());
			await waitFor(() => expect(patches()).toEqual([{ instructions: null }]));
			await waitFor(() => expect(input).toHaveValue(""));
			// Blank again, it is as saved.
			await user.type(input, " ");
			expect(saveButton()).toBeDisabled();
		});

		it("keeps the text when saving fails", async () => {
			mockProject("Be brief.", {
				routes: [
					[
						"PATCH",
						/^\/api\/projects\/pr1$/,
						() =>
							new Reply(500, {
								error: { code: "internal_error", message: "boom" },
							}),
					],
				],
			});
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			await user.click(saveButton());
			await waitFor(() =>
				expect(shownToasts()).toEqual([
					['Could not save the instructions of the project "Research"', "boom"],
				]),
			);
			await waitFor(() => expect(saveButton()).toBeEnabled());
			expect(input).toBeInTheDocument();
			expect(input).toHaveValue("Be brief.!");
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			await answerQuestion("Keep editing");
			expect(router.state.location.search).toEqual({ tab: "system-prompt" });
		});

		it("keeps the edits made while saving", async () => {
			const saving = deferred();
			const { patches } = mockProject("Be brief", {
				saving: () => saving.promise,
			});
			const { input, user } = await openTab();
			await user.type(input, "!");
			await user.click(saveButton());
			expect(
				await screen.findByRole("button", { name: "Saving..." }),
			).toBeDisabled();
			// Back to the text before this save.
			await user.type(input, "{Backspace}");
			expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
			saving.resolve();
			await waitFor(() => expect(saveButton()).toBeEnabled());
			expect(input).toHaveValue("Be brief");
			await user.click(saveButton());
			await waitFor(() =>
				expect(patches()).toEqual([
					{ instructions: "Be brief!" },
					{ instructions: "Be brief" },
				]),
			);
		});

		it("leaves the tab once the changes being saved are saved", async () => {
			const saving = deferred();
			const { patches } = mockProject("Be brief.", {
				saving: () => saving.promise,
			});
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			await user.click(saveButton());
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			const dialog = await screen.findByRole("dialog");
			expect(dialog).toHaveTextContent(
				"Your changes to the instructions are still being saved.",
			);
			expect(
				within(dialog).getByRole("button", { name: "Discard changes" }),
			).toBeDisabled();
			expect(router.state.location.search).toEqual({ tab: "system-prompt" });

			saving.resolve();
			await waitFor(() => expect(router.state.location.search).toEqual({}));
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(patches()).toEqual([{ instructions: "Be brief.!" }]);
			await user.click(screen.getByRole("tab", { name: "System Prompt" }));
			expect(
				await screen.findByRole("textbox", { name: "Instructions" }),
			).toHaveValue("Be brief.!");
			expect(screen.queryByText("Unsaved changes")).toBeNull();
		});

		it("asks about discarding again when saving fails meanwhile", async () => {
			const saving = deferred();
			mockProject("Be brief.", {
				routes: [
					[
						"PATCH",
						/^\/api\/projects\/pr1$/,
						async () => {
							await saving.promise;
							return new Reply(500, {
								error: { code: "internal_error", message: "boom" },
							});
						},
					],
				],
			});
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			await user.click(saveButton());
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			const discard = await screen.findByRole("button", {
				name: "Discard changes",
			});
			expect(discard).toBeDisabled();
			saving.resolve();
			await waitFor(() => expect(discard).toBeEnabled());
			await answerQuestion("Keep editing");
			expect(router.state.location.search).toEqual({ tab: "system-prompt" });
			expect(input).toBeInTheDocument();
			expect(input).toHaveValue("Be brief.!");
		});

		it.each([
			{ edit: "?", value: "Be brief.!?" },
			// Back to the text before this save.
			{ edit: "{Backspace}", value: "Be brief." },
		])(
			"keeps asking about the edit $edit made while saving",
			async ({ edit, value }) => {
				const saving = deferred();
				mockProject("Be brief.", { saving: () => saving.promise });
				const { router, input, user } = await openTab();
				await user.type(input, "!");
				await user.click(saveButton());
				await user.type(input, edit);
				await user.click(screen.getByRole("tab", { name: "Chats" }));
				const discard = await screen.findByRole("button", {
					name: "Discard changes",
				});
				expect(discard).toBeDisabled();
				saving.resolve();
				await waitFor(() => expect(discard).toBeEnabled());
				await answerQuestion("Keep editing");
				expect(router.state.location.search).toEqual({ tab: "system-prompt" });
				expect(input).toHaveValue(value);
			},
		);

		it("follows changes made elsewhere until edited", async () => {
			const { state, api } = mockProject("Be brief.");
			const { input, user } = await openTab();
			state.instructions = "Elsewhere";
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() => expect(input).toHaveValue("Elsewhere"));
			expect(saveButton()).toBeDisabled();

			// Edited and put back, it follows again.
			await user.type(input, "!{Backspace}");
			state.instructions = "Again";
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() => expect(input).toHaveValue("Again"));

			await user.type(input, "!");
			state.instructions = "Too late";
			const fetches = () =>
				api.requests.filter(
					(r) => r.method === "GET" && r.path === "/api/projects/pr1",
				).length;
			const before = fetches();
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() => expect(fetches()).toBe(before + 1));
			await user.type(input, "!");
			expect(input).toHaveValue("Again!!");
			expect(saveButton()).toBeEnabled();
		});

		it("compares the text regardless of the kind of line breaks", async () => {
			const { patches } = mockProject("a\r\nb");
			const { router, input, user } = await openTab();
			expect(input).toHaveValue("a\nb");
			expect(saveButton()).toBeDisabled();
			await user.type(input, "!");
			expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
			await user.type(input, "{Backspace}");
			expect(screen.queryByText("Unsaved changes")).toBeNull();
			expect(saveButton()).toBeDisabled();
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			await waitFor(() => expect(router.state.location.search).toEqual({}));
			expect(patches()).toEqual([]);
		});

		it("asks before another tab is shown with unsaved changes", async () => {
			mockProject("Be brief.");
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			await answerQuestion("Keep editing");
			expect(router.state.location.search).toEqual({ tab: "system-prompt" });
			expect(input).toBeInTheDocument();
			expect(input).toHaveValue("Be brief.!");

			await user.click(screen.getByRole("tab", { name: "Chats" }));
			await answerQuestion("Discard changes");
			await waitFor(() => expect(router.state.location.search).toEqual({}));
			await user.click(screen.getByRole("tab", { name: "System Prompt" }));
			expect(
				await screen.findByRole("textbox", { name: "Instructions" }),
			).toHaveValue("Be brief.");
			await user.click(screen.getByRole("tab", { name: "Documents" }));
			await waitFor(() =>
				expect(router.state.location.search).toEqual({ tab: "documents" }),
			);
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it("drops a draft that became the saved text when the tab is left", async () => {
			const { state } = mockProject("Be brief.");
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			state.instructions = "Be brief.!";
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() =>
				expect(screen.queryByText("Unsaved changes")).toBeNull(),
			);
			await user.click(screen.getByRole("tab", { name: "Chats" }));
			await waitFor(() => expect(router.state.location.search).toEqual({}));
			await user.click(screen.getByRole("tab", { name: "System Prompt" }));
			const shown = await screen.findByRole("textbox", {
				name: "Instructions",
			});
			state.instructions = "Elsewhere";
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() => expect(shown).toHaveValue("Elsewhere"));
			expect(screen.queryByText("Unsaved changes")).toBeNull();
		});

		describe("when the project is moved to the trash elsewhere", () => {
			async function trash(state: Partial<Project>) {
				state.deletedAt = 5;
				appEvents().onEvent({ type: "project", projectId: "pr1" });
				const restore = await screen.findByRole("button", { name: "Restore" });
				expect(
					screen.queryByRole("textbox", { name: "Instructions" }),
				).toBeNull();
				return async () => {
					await userEvent.click(restore);
					return screen.findByRole("textbox", { name: "Instructions" });
				};
			}

			it("shows the unsaved changes again once restored", async () => {
				const { state } = mockProject("Be brief.");
				const { router, input, user } = await openTab();
				await user.type(input, "!");
				const restore = await trash(state);
				expect(await restore()).toHaveValue("Be brief.!");
				expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
				expect(saveButton()).toBeEnabled();
				await user.click(screen.getByRole("tab", { name: "Chats" }));
				await answerQuestion("Discard changes");
				await waitFor(() => expect(router.state.location.search).toEqual({}));
			});

			it("follows the project again once restored when a save ended meanwhile", async () => {
				const saving = deferred();
				const { state } = mockProject("Be brief.", {
					saving: () => saving.promise,
				});
				const { input, user } = await openTab();
				await user.type(input, "!");
				await user.click(saveButton());
				const restore = await trash(state);
				saving.resolve();
				expect(await screen.findByText("Saved")).toBeInTheDocument();
				const restored = await restore();
				expect(restored).toHaveValue("Be brief.!");
				state.instructions = "Elsewhere";
				appEvents().onEvent({ type: "project", projectId: "pr1" });
				await waitFor(() => expect(restored).toHaveValue("Elsewhere"));
			});
		});

		it("asks after a chat was started with unsaved changes, and keeps both", async () => {
			const { api } = mockProject("Be brief.", {
				routes: [
					[
						"POST",
						/^\/api\/conversations$/,
						() => conversation.withoutMessages("new1", { projectId: "pr1" }),
					],
					[
						"POST",
						/^\/api\/conversations\/new1\/messages$/,
						() => ({ messages: [userMessage], generation: null }),
					],
				],
			});
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			const box = screen.getByRole("textbox", { name: "Message" });
			await user.type(box, "Hello{Control>}{Enter}{/Control}");
			await answerQuestion("Keep editing");
			expect(router.state.location.pathname).toBe("/p/pr1");
			expect(input).toHaveValue("Be brief.!");
			expect(box).toHaveValue("");
			expect(
				api.requests.filter((r) => r.method !== "GET").map((r) => r.path),
			).toEqual(["/api/conversations", "/api/conversations/new1/messages"]);
		});

		it("goes home without asking when the project is deleted", async () => {
			mockProject("Be brief.");
			const { router, input, user } = await openTab();
			await user.type(input, "!");
			await user.click(screen.getByRole("button", { name: "Project actions" }));
			await user.click(
				await screen.findByRole("menuitem", { name: "Delete…" }),
			);
			await user.click(
				within(await screen.findByRole("dialog")).getByRole("button", {
					name: "Delete project",
				}),
			);
			await waitFor(() => expect(router.state.location.pathname).toBe("/"));
			expect(
				await screen.findByText('Project "Research" moved to the trash'),
			).toBeInTheDocument();
			expect(screen.queryByRole("dialog")).toBeNull();
		});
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
		await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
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
			["GET", /^\/api\/projects\/pr1$/, () => research({ conversationCount })],
		]);
		await renderApp("/p/pr1");
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "Project actions" }),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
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

		it("tells when it cannot be restored", async () => {
			mockApi([
				...presetRoutes,
				["GET", /^\/api\/projects\/pr1$/, () => research({ deletedAt: 5 })],
				[
					"POST",
					/^\/api\/projects\/pr1\/restore$/,
					() =>
						new Reply(500, {
							error: { code: "internal", message: "Disk full" },
						}),
				],
			]);
			await renderApp("/p/pr1");
			await userEvent.click(
				await screen.findByRole("button", { name: "Restore" }),
			);
			await waitFor(() =>
				expect(shownToasts()).toEqual([
					['Could not restore the project "Research"', "Disk full"],
				]),
			);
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

	it("keeps telling so while a missing project is fetched again", async () => {
		const response = deferred();
		let requests = 0;
		mockApi([
			[
				"GET",
				/^\/api\/projects\/gone$/,
				async () => {
					requests += 1;
					if (requests > 1) await response.promise;
					return new Reply(404, {
						error: { code: "not_found", message: "Not found" },
					});
				},
			],
		]);
		const { queryClient } = await renderApp("/p/gone");
		expect(
			await screen.findByText("This project does not exist."),
		).toBeInTheDocument();
		appEvents().onEvent({ type: "conversation", id: "c1", detail: false });
		await waitFor(() => expect(requests).toBe(2));
		// The screen follows the query's state a moment later.
		await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
		expect(
			screen.getByText("This project does not exist."),
		).toBeInTheDocument();
		expect(screen.queryByText(/Loading/)).toBeNull();
		response.resolve();
		await waitFor(() => expect(queryClient.isFetching()).toBe(0));
		expect(
			screen.getByText("This project does not exist."),
		).toBeInTheDocument();
	});
});
