import { CreateProjectBodySchema, UpdateProjectBodySchema } from "@caw/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversation, project, projectDocument } from "../../test-fixtures.ts";
import {
	appEvents,
	deferred,
	expectNameInTooltip,
	menuItemVariants,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

function projectsSection() {
	return screen.getByRole("region", { name: "Projects" });
}

describe("SidebarProjects", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		localStorage.clear();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("lists the projects in the order of the API", async () => {
		let items = [
			project("pr1", { name: "Beta" }),
			project("pr2", { name: "Alpha" }),
		];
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
		items = [
			project("pr2", { name: "Alpha" }),
			project("pr1", { name: "Beta" }),
		];
		appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
		await waitFor(async () => expect(await names()).toEqual(["Alpha", "Beta"]));
	});

	it("fetches the list again on a project event", async () => {
		let items = [project("pr1", { name: "Beta" })];
		mockApi([["GET", /^\/api\/projects$/, () => ({ items })]]);
		await renderApp("/settings/general");
		await within(projectsSection()).findByRole("link", { name: "Beta" });
		items = [project("pr1", { name: "Renamed" })];
		appEvents().onEvent({ type: "project", projectId: "pr1" });
		expect(
			await within(projectsSection()).findByRole("link", { name: "Renamed" }),
		).toBeInTheDocument();
	});

	it("creates a project and opens it", async () => {
		const created = project("pr9", { name: "New one" });
		const api = mockApi([
			[
				"POST",
				/^\/api\/projects$/,
				({ body }) =>
					CreateProjectBodySchema.parse(body).name === "Taken"
						? new Reply(400, {
								error: { code: "bad_request", message: "Not this one" },
							})
						: created,
			],
			["GET", /^\/api\/projects\/pr9$/, () => created],
		]);
		const { router } = await renderApp("/settings/general");
		const user = userEvent.setup();
		const create = within(projectsSection()).getByRole("button", {
			name: "New project",
		});
		await expectNameInTooltip(create, "New project");
		await user.click(create);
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
		expect(screen.queryByText('Project "New one" created')).toBeNull();
	});

	it("only tells of a project created after its dialog was closed", async () => {
		const beta = project("pr1", { name: "Beta" });
		const created = project("pr9", { name: "New one" });
		const held = deferred();
		mockApi([
			["GET", /^\/api\/projects$/, () => ({ items: [beta] })],
			[
				"POST",
				/^\/api\/projects$/,
				async () => {
					await held.promise;
					return created;
				},
			],
			["GET", /^\/api\/projects\/pr9$/, () => created],
		]);
		const { router } = await renderApp("/settings/general");
		const user = userEvent.setup();
		await user.click(
			within(projectsSection()).getByRole("button", { name: "New project" }),
		);
		await user.type(
			await screen.findByRole("textbox", { name: "Name" }),
			"New one{Enter}",
		);
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();

		await user.click(
			await within(projectsSection()).findByRole("button", {
				name: "Actions for Beta",
			}),
		);
		await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
		const next = await screen.findByRole("dialog", { name: "Rename project" });
		const input = within(next).getByRole("textbox", { name: "Name" });
		await user.type(input, " draft");
		held.resolve();
		expect(
			await screen.findByText('Project "New one" created'),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/settings/general");
		expect(next).toBeInTheDocument();
		expect(input).toHaveValue("Beta draft");

		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("link", { name: "Open" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/p/pr9"));
	});

	it("keeps the section folded across reloads", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/projects$/,
				() => ({ items: [project("pr1", { name: "Beta" })] }),
			],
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
				() => ({
					items: [
						project("pr1", { name: "Beta" }),
						project("pr2", { name: "Alpha" }),
					],
				}),
			],
			["GET", /^\/api\/projects\/pr1$/, () => project("pr1", { name: "Beta" })],
			[
				"GET",
				/^\/api\/projects\/pr2$/,
				() => project("pr2", { name: "Alpha" }),
			],
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				() => conversation.detail("c1", { projectId: "pr2" }),
			],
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

	async function chooseAction(name: string, item: string) {
		const user = userEvent.setup();
		await user.click(
			await within(projectsSection()).findByRole("button", {
				name: `Actions for ${name}`,
			}),
		);
		await user.click(await screen.findByRole("menuitem", { name: item }));
		return user;
	}

	describe("rename", () => {
		const beta = project("pr1", {
			name: "Beta",
			presetId: "p1",
			instructions: "Be brief.",
		});

		async function openRename() {
			const user = await chooseAction("Beta", "Rename…");
			const dialog = within(
				await screen.findByRole("dialog", { name: "Rename project" }),
			);
			return {
				user,
				dialog,
				input: dialog.getByRole("textbox", { name: "Name" }),
				save: dialog.getByRole("button", { name: "Save" }),
			};
		}

		it("sends only the trimmed name, and closes", async () => {
			let current = beta;
			const api = mockApi([
				["GET", /^\/api\/projects$/, () => ({ items: [current] })],
				["GET", /^\/api\/projects\/pr1$/, () => current],
				[
					"PATCH",
					/^\/api\/projects\/pr1$/,
					({ body }) => {
						current = { ...current, ...UpdateProjectBodySchema.parse(body) };
						return current;
					},
				],
			]);
			await renderApp("/p/pr1");
			const { user, input } = await openRename();
			expect(input).toHaveValue("Beta");
			expect(input).toHaveAttribute("maxlength", "200");
			await user.clear(input);
			await user.type(input, "  Gamma  {Enter}");
			expect(
				await within(projectsSection()).findByRole("link", { name: "Gamma" }),
			).toBeInTheDocument();
			expect(
				await screen.findByRole("heading", { name: "Gamma" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
			expect(
				api.requests.filter((r) => r.method === "PATCH").map((r) => r.body),
			).toEqual([{ name: "Gamma" }]);
		});

		it("asks for a name only once saving without one is tried", async () => {
			const api = mockApi([
				["GET", /^\/api\/projects$/, () => ({ items: [beta] })],
				["PATCH", /^\/api\/projects\/pr1$/, () => beta],
			]);
			await renderApp("/settings/general");
			const { user, dialog, input, save } = await openRename();
			const patches = () => api.requests.filter((r) => r.method === "PATCH");
			await user.clear(input);
			await user.type(input, "   ");
			expect(dialog.queryByText("Required")).toBeNull();
			expect(save).toBeEnabled();
			await user.click(save);
			expect(input).toHaveAccessibleDescription("Required");
			expect(save).toBeEnabled();
			expect(patches()).toEqual([]);

			await user.type(input, "Gamma");
			expect(dialog.queryByText("Required")).toBeNull();
			await user.click(save);
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(patches().map((r) => r.body)).toEqual([{ name: "Gamma" }]);
		});

		it("does not save an unchanged name", async () => {
			mockApi([["GET", /^\/api\/projects$/, () => ({ items: [beta] })]]);
			await renderApp("/settings/general");
			const { user, input, save } = await openRename();
			expect(save).toBeDisabled();
			await user.clear(input);
			await user.type(input, " Beta ");
			expect(save).toBeDisabled();
			await user.type(input, "x");
			expect(save).toBeEnabled();
		});

		it("keeps the typed name when saving fails", async () => {
			mockApi([
				["GET", /^\/api\/projects$/, () => ({ items: [beta] })],
				[
					"PATCH",
					/^\/api\/projects\/pr1$/,
					() =>
						new Reply(500, {
							error: { code: "internal_error", message: "boom" },
						}),
				],
			]);
			await renderApp("/settings/general");
			const { user, input, save } = await openRename();
			await user.clear(input);
			await user.type(input, "Kept{Enter}");
			expect(await screen.findByText(/boom/)).toBeInTheDocument();
			await waitFor(() => expect(save).toBeEnabled());
			expect(input).toBeInTheDocument();
			expect(input).toHaveValue("Kept");
		});
	});

	describe("a failure after the dialog was closed", () => {
		it.each([
			{
				operation: "creating",
				open: async (user: UserEvent) => {
					await user.click(
						within(projectsSection()).getByRole("button", {
							name: "New project",
						}),
					);
				},
				submit: async (user: UserEvent, dialog: HTMLElement) => {
					const name = within(dialog).getByRole("textbox", { name: "Name" });
					await user.type(name, " Atlas {Enter}");
					// Typed too late to be what was submitted.
					await user.type(name, "!");
				},
				told: 'Could not create the project "Atlas"',
			},
			{
				operation: "renaming",
				open: () => chooseAction("Beta", "Rename…"),
				submit: async (user: UserEvent, dialog: HTMLElement) => {
					await user.type(
						within(dialog).getByRole("textbox", { name: "Name" }),
						"x{Enter}",
					);
				},
				told: 'Could not rename the project "Beta"',
			},
			{
				operation: "deleting",
				open: () => chooseAction("Beta", "Delete…"),
				submit: async (user: UserEvent, dialog: HTMLElement) => {
					await user.click(
						within(dialog).getByRole("button", { name: "Delete project" }),
					);
				},
				told: 'Could not delete the project "Beta"',
			},
		])("is told in a toast: $operation", async ({ open, submit, told }) => {
			const held = deferred();
			const refuse = async () => {
				await held.promise;
				return new Reply(500, {
					error: { code: "internal", message: "Disk full" },
				});
			};
			mockApi([
				[
					"GET",
					/^\/api\/projects$/,
					() => ({
						items: [
							project("pr1", { name: "Beta" }),
							project("pr2", { name: "Alpha" }),
						],
					}),
				],
				["POST", /^\/api\/projects$/, refuse],
				["PATCH", /^\/api\/projects\/pr1$/, refuse],
				["DELETE", /^\/api\/projects\/pr1$/, refuse],
			]);
			await renderApp("/settings/general");
			const user = userEvent.setup();
			await open(user);
			await submit(user, await screen.findByRole("dialog"));
			await user.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();

			await chooseAction("Alpha", "Rename…");
			const next = await screen.findByRole("dialog", {
				name: "Rename project",
			});
			const input = within(next).getByRole("textbox", { name: "Name" });
			await user.type(input, " draft");
			held.resolve();
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
			expect(next).toBeInTheDocument();
			expect(within(next).queryByRole("alert")).toBeNull();
			expect(input).toHaveValue("Alpha draft");
		});
	});

	describe("a dialog open while its project goes away", () => {
		// One project, which `setItems` replaces, as another tab would. It can
		// no longer be changed.
		async function openDialog(item: string, dialogName: string) {
			let items = [project("pr1", { name: "Beta" })];
			const refused = () =>
				new Reply(409, {
					error: { code: "project_deleted", message: "In the trash" },
				});
			mockApi([
				["GET", /^\/api\/projects$/, () => ({ items })],
				["PATCH", /^\/api\/projects\/pr1$/, refused],
				["DELETE", /^\/api\/projects\/pr1$/, refused],
			]);
			await renderApp("/settings/general");
			const user = await chooseAction("Beta", item);
			const dialog = await screen.findByRole("dialog", { name: dialogName });
			const setItems = (next: typeof items) => {
				items = next;
				appEvents().onEvent({ type: "project", projectId: "pr1" });
			};
			setItems([]);
			expect(await screen.findByText("No projects yet")).toBeInTheDocument();
			expect(dialog).toBeInTheDocument();
			return { user, dialog, setItems };
		}

		it.each([
			["Rename…", "Rename project"],
			["Delete…", 'Delete "Beta"?'],
		])("keeps it until closed, and closed then: %s", async (item, name) => {
			const { user, setItems } = await openDialog(item, name);
			await user.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
			setItems([project("pr2", { name: "Alpha" })]);
			expect(
				await within(projectsSection()).findByRole("link", { name: "Alpha" }),
			).toBeInTheDocument();
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it("shows the server's error when renaming", async () => {
			const { user, dialog } = await openDialog("Rename…", "Rename project");
			await user.type(
				within(dialog).getByRole("textbox", { name: "Name" }),
				"x{Enter}",
			);
			expect(await within(dialog).findByRole("alert")).toHaveTextContent(
				"In the trash",
			);
			// Not also in a toast.
			expect(screen.getAllByText("In the trash")).toHaveLength(1);
		});

		it("shows the server's error when deleting", async () => {
			const { user, dialog } = await openDialog("Delete…", 'Delete "Beta"?');
			await user.click(
				within(dialog).getByRole("button", { name: "Delete project" }),
			);
			expect(await within(dialog).findByRole("alert")).toHaveTextContent(
				"In the trash",
			);
		});
	});

	it("marks only the item that deletes as destructive", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/projects$/,
				() => ({ items: [project("pr1", { name: "Beta" })] }),
			],
		]);
		await renderApp("/settings/general");
		await userEvent.click(
			await within(projectsSection()).findByRole("button", {
				name: "Actions for Beta",
			}),
		);
		expect(await menuItemVariants()).toEqual([
			["Rename…", "default"],
			["Delete…", "destructive"],
		]);
	});

	describe("delete", () => {
		// Two projects, of which "Beta" can be deleted, once `held` if given.
		function mockProjects(held?: Promise<void>) {
			let items = [
				project("pr1", { name: "Beta", conversationCount: 3 }),
				project("pr2", { name: "Alpha" }),
			];
			return mockApi([
				["GET", /^\/api\/projects$/, () => ({ items })],
				[
					"GET",
					/^\/api\/projects\/(pr\d)$/,
					({ params: [id = ""] }) =>
						project(id, {
							name: "Open",
							deletedAt: items.some((item) => item.id === id) ? null : 5,
						}),
				],
				[
					"GET",
					/^\/api\/projects\/pr1\/documents\/d1$/,
					() => projectDocument.detail("d1", { text: "Hello" }),
				],
				[
					"GET",
					/^\/api\/conversations\/c(\d)$/,
					({ params }) =>
						conversation.detail(`c${params[0]}`, {
							projectId: `pr${params[0]}`,
						}),
				],
				[
					"DELETE",
					/^\/api\/projects\/pr1$/,
					async () => {
						await held;
						items = items.filter((item) => item.id !== "pr1");
						return undefined;
					},
				],
			]);
		}

		async function confirmDeletion() {
			const user = await chooseAction("Beta", "Delete…");
			const dialog = within(
				await screen.findByRole("dialog", { name: 'Delete "Beta"?' }),
			);
			await user.click(dialog.getByRole("button", { name: "Delete project" }));
			return user;
		}

		async function expectDeleted() {
			expect(
				await screen.findByText('Project "Beta" moved to the trash'),
			).toBeInTheDocument();
			await waitFor(() =>
				expect(
					within(projectsSection()).queryByRole("link", { name: "Beta" }),
				).toBeNull(),
			);
			expect(screen.queryByRole("dialog")).toBeNull();
		}

		it("asks first, and does nothing when cancelled", async () => {
			const api = mockProjects();
			await renderApp("/settings/general");
			const user = await chooseAction("Beta", "Delete…");
			const dialog = await screen.findByRole("dialog", {
				name: 'Delete "Beta"?',
			});
			expect(dialog).toHaveTextContent(
				"The project is moved to the trash with its documents and 3 conversations.",
			);
			await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(api.requests.some((r) => r.method === "DELETE")).toBe(false);
			expect(
				within(projectsSection()).getByRole("link", { name: "Beta" }),
			).toBeInTheDocument();
		});

		it.each([
			["the project", "/p/pr1"],
			["a document of the project", "/p/pr1/documents/d1"],
			["a conversation of the project", "/c/c1"],
		])("goes home from %s", async (_name, path) => {
			mockProjects();
			const { router } = await renderApp(path);
			await waitFor(() =>
				expect(
					within(projectsSection()).getByRole("link", { name: "Beta" }),
				).toHaveAttribute("aria-current"),
			);
			await confirmDeletion();
			await expectDeleted();
			expect(router.state.location.pathname).toBe("/");
		});

		it.each([
			["another page", "/settings/general"],
			["another project", "/p/pr2"],
			["a conversation of another project", "/c/c2"],
		])("stays on %s", async (_name, path) => {
			mockProjects();
			const { router } = await renderApp(path);
			await confirmDeletion();
			await expectDeleted();
			expect(router.state.location.pathname).toBe(path);
		});

		it("goes by the page shown when the deletion was confirmed", async () => {
			const held = deferred();
			mockProjects(held.promise);
			const { router } = await renderApp("/settings/general");
			await confirmDeletion();
			await router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "c1" },
			});
			await waitFor(() =>
				expect(
					// Behind the dialog.
					screen.getByRole("link", { name: "Beta", hidden: true }),
				).toHaveAttribute("aria-current"),
			);
			held.resolve();
			await expectDeleted();
			expect(router.state.location.pathname).toBe("/c/c1");
		});

		it("stays on another project opened meanwhile, with what was typed there", async () => {
			const held = deferred();
			mockProjects(held.promise);
			const { router } = await renderApp("/p/pr1");
			const user = await confirmDeletion();
			await user.keyboard("{Escape}");
			await router.navigate({
				to: "/p/$projectId",
				params: { projectId: "pr2" },
				search: { tab: "system-prompt" },
			});
			const input = await screen.findByRole("textbox", {
				name: "Instructions",
			});
			await user.type(input, "Be brief.");
			held.resolve();
			await expectDeleted();
			expect(router.state.location.pathname).toBe("/p/pr2");
			expect(input).toBeInTheDocument();
			expect(input).toHaveValue("Be brief.");
		});

		it("goes home from another page of the project opened meanwhile", async () => {
			const held = deferred();
			mockProjects(held.promise);
			const { router } = await renderApp("/p/pr1");
			const user = await confirmDeletion();
			await user.keyboard("{Escape}");
			await router.navigate({
				to: "/p/$projectId/documents/$documentId",
				params: { projectId: "pr1", documentId: "d1" },
			});
			expect(
				await screen.findByRole("textbox", { name: "Text" }),
			).toBeInTheDocument();
			held.resolve();
			await expectDeleted();
			expect(router.state.location.pathname).toBe("/");
		});

		it("shows that the project is in the trash when it was opened meanwhile", async () => {
			const held = deferred();
			mockProjects(held.promise);
			const { router } = await renderApp("/");
			const user = await confirmDeletion();
			await user.keyboard("{Escape}");
			await user.click(
				within(projectsSection()).getByRole("link", { name: "Beta" }),
			);
			expect(
				await screen.findByRole("button", { name: "Project actions" }),
			).toBeInTheDocument();
			held.resolve();
			await expectDeleted();
			expect(
				await screen.findByText(/This project is in the trash/),
			).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Project actions" }),
			).toBeNull();
			expect(router.state.location.pathname).toBe("/p/pr1");
		});

		it("leaves a dialog opened meanwhile for another project", async () => {
			const held = deferred();
			mockProjects(held.promise);
			await renderApp("/settings/general");
			const user = await confirmDeletion();
			await user.keyboard("{Escape}");
			await chooseAction("Alpha", "Delete…");
			const next = await screen.findByRole("dialog", {
				name: 'Delete "Alpha"?',
			});
			held.resolve();
			expect(
				await screen.findByText('Project "Beta" moved to the trash'),
			).toBeInTheDocument();
			await waitFor(() =>
				expect(
					screen.queryByRole("link", { name: "Beta", hidden: true }),
				).toBeNull(),
			);
			expect(next).toBeInTheDocument();
		});

		it.each([
			["a document", "/p/pr1/documents/d1", "Text"],
			["the instructions", "/p/pr1?tab=system-prompt", "Instructions"],
		])(
			"goes home without asking about unsaved changes to %s",
			async (_name, path, field) => {
				mockProjects();
				const { router } = await renderApp(path);
				await userEvent.type(
					await screen.findByRole("textbox", { name: field }),
					"!",
				);
				await confirmDeletion();
				await expectDeleted();
				expect(router.state.location.pathname).toBe("/");
			},
		);

		it("shows a failure in the dialog and stays", async () => {
			mockApi([
				[
					"GET",
					/^\/api\/projects$/,
					() => ({ items: [project("pr1", { name: "Beta" })] }),
				],
				[
					"GET",
					/^\/api\/projects\/pr1$/,
					() => project("pr1", { name: "Beta" }),
				],
				[
					"DELETE",
					/^\/api\/projects\/pr1$/,
					() =>
						new Reply(500, { error: { code: "internal", message: "Oops" } }),
				],
			]);
			const { router } = await renderApp("/p/pr1");
			await confirmDeletion();
			expect(
				await within(screen.getByRole("dialog")).findByRole("alert"),
			).toHaveTextContent("Oops");
			expect(router.state.location.pathname).toBe("/p/pr1");
		});
	});
});
