import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDocumentDetail } from "../../api/types.ts";
import { project, projectDocument } from "../../test-fixtures.ts";
import {
	type ApiRoute,
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const research = project("pr1", { name: "Research", documentCount: 1 });

const memo = (overrides: Partial<ProjectDocumentDetail> = {}) =>
	projectDocument.detail("d1", { name: "Memo", text: "Hello", ...overrides });

const pdf = memo({
	name: "paper.pdf",
	mediaType: "application/pdf",
	fileHash: "f2",
	chars: 10,
	editable: false,
	text: "Page text.",
});

function routes(
	document: () => unknown,
	shownProject: unknown = research,
): ApiRoute[] {
	return [
		["GET", /^\/api\/presets$/, () => []],
		["GET", /^\/api\/projects\/pr1$/, () => shownProject],
		["GET", /^\/api\/projects\/pr1\/documents$/, () => ({ items: [] })],
		["GET", /^\/api\/projects\/pr1\/documents\/d1$/, () => document()],
	];
}

function member(body: unknown, key: string): string | undefined {
	if (typeof body !== "object" || body === null || !(key in body)) {
		return undefined;
	}
	const value: unknown = Object.getOwnPropertyDescriptor(body, key)?.value;
	return typeof value === "string" ? value : undefined;
}

function patches(api: ReturnType<typeof mockApi>) {
	return api.requests
		.filter((r) => r.method === "PATCH")
		.map((r) => ({ path: r.path, body: r.body }));
}

const typeField = () => screen.getByRole("combobox", { name: "Type" });

async function openTypes(user: ReturnType<typeof userEvent.setup>) {
	await user.click(typeField());
	return screen.getAllByRole("option").map((option) => option.textContent);
}

async function chooseType(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
) {
	await user.click(typeField());
	await user.click(screen.getByRole("option", { name }));
}

describe("project document page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("edits and saves a text document", async () => {
		let current = memo();
		let release: () => void = () => {};
		const api = mockApi([
			...routes(() => current),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				async ({ body }) => {
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					const name = member(body, "name") ?? current.name;
					const text = member(body, "text") ?? current.text;
					current = { ...current, name, text, chars: text.length };
					const { text: _, ...rest } = current;
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("heading", { name: "Memo" }),
		).toBeInTheDocument();
		expect(document.title).toContain("Memo");
		const save = screen.getByRole("button", { name: "Save" });
		expect(save).toBeDisabled();
		const text = screen.getByRole("textbox", { name: "Text" });
		expect(text).toHaveValue("Hello");
		expect(text).not.toHaveAttribute("readonly");

		const name = screen.getByRole("textbox", { name: "Name" });
		await user.clear(name);
		await user.type(name, "Notes");
		await user.type(text, ", world");
		expect(save).toBeEnabled();
		await user.click(save);
		expect(
			await screen.findByRole("button", { name: "Saving…" }),
		).toBeDisabled();
		release();
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Save" })).toBeDisabled(),
		);
		expect(patches(api)).toEqual([
			{
				path: "/api/projects/pr1/documents/d1",
				body: { name: "Notes", text: "Hello, world" },
			},
		]);
		expect(
			await screen.findByRole("heading", { name: "Notes" }),
		).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Text" })).toHaveValue(
			"Hello, world",
		);
	});

	it("asks for a name only once saving without one is tried", async () => {
		let current = memo();
		const api = mockApi([
			...routes(() => current),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				({ body }) => {
					current = { ...current, name: member(body, "name") ?? current.name };
					const { text: _, ...rest } = current;
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const name = await screen.findByRole("textbox", { name: "Name" });
		const save = screen.getByRole("button", { name: "Save" });
		await user.clear(name);
		expect(screen.queryByText("Required")).toBeNull();
		expect(save).toBeEnabled();
		await user.type(name, "{Enter}");
		expect(name).toHaveAccessibleDescription("Required");
		await user.type(name, "N");
		expect(screen.queryByText("Required")).toBeNull();
		await user.clear(name);
		expect(name).toHaveAccessibleDescription("Required");
		await user.click(save);
		expect(save).toBeEnabled();
		expect(patches(api)).toEqual([]);

		await user.type(name, "Notes");
		await user.click(save);
		expect(
			await screen.findByRole("heading", { name: "Notes" }),
		).toBeInTheDocument();
		expect(patches(api).map((p) => p.body)).toEqual([{ name: "Notes" }]);
		await waitFor(() => expect(save).toBeDisabled());

		// The next edit starts without errors again.
		await user.clear(name);
		expect(save).toBeEnabled();
		expect(screen.queryByText("Required")).toBeNull();
	});

	it("sends only what changed", async () => {
		const api = mockApi([
			...routes(() => memo()),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() => {
					const { text: _, ...rest } = memo({ chars: 6 });
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		await user.type(await screen.findByRole("textbox", { name: "Text" }), "!");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(patches(api)).toHaveLength(1));
		expect(patches(api)[0]?.body).toEqual({ text: "Hello!" });
	});

	it("changes the type alone, unless it is put back", async () => {
		let current = memo();
		const api = mockApi([
			...routes(() => current),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				({ body }) => {
					current = {
						...current,
						mediaType: member(body, "mediaType") ?? current.mediaType,
					};
					const { text: _, ...rest } = current;
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const save = await screen.findByRole("button", { name: "Save" });
		expect(typeField()).toHaveTextContent("Markdown");
		expect(screen.getByText("5 chars")).toBeInTheDocument();
		expect(await openTypes(user)).toEqual(["Markdown", "Text"]);
		await user.click(screen.getByRole("option", { name: "Text" }));
		expect(typeField()).toHaveTextContent("Text");
		expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();
		expect(save).toBeEnabled();

		await chooseType(user, "Markdown");
		expect(screen.queryByText(/Unsaved changes/)).toBeNull();
		expect(save).toBeDisabled();

		await chooseType(user, "Text");
		await user.click(save);
		await waitFor(() =>
			expect(screen.queryByText(/Unsaved changes/)).toBeNull(),
		);
		expect(patches(api).map((p) => p.body)).toEqual([
			{ mediaType: "text/plain" },
		]);
		expect(typeField()).toHaveTextContent("Text");
		expect(save).toBeDisabled();
	});

	it("offers a type other than Markdown and Text while the document has it", async () => {
		let current = memo({ mediaType: "application/json" });
		const saving = deferred();
		const api = mockApi([
			...routes(() => current),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				async ({ body }) => {
					if (patches(api).length === 1) await saving.promise;
					current = {
						...current,
						mediaType: member(body, "mediaType") ?? current.mediaType,
					};
					const { text: _, ...rest } = current;
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const save = await screen.findByRole("button", { name: "Save" });
		expect(typeField()).toHaveTextContent("JSON");
		expect(await openTypes(user)).toEqual(["Markdown", "Text", "JSON"]);
		await user.click(screen.getByRole("option", { name: "Markdown" }));
		await user.click(save);
		await screen.findByRole("button", { name: "Saving…" });

		// Put back while saving: an edit of the document's type to come.
		await chooseType(user, "JSON");
		saving.resolve();
		await waitFor(() => expect(save).toBeEnabled());
		expect(typeField()).toHaveTextContent("JSON");
		await chooseType(user, "Markdown");
		expect(save).toBeDisabled();
		expect(await openTypes(user)).toEqual(["Markdown", "Text"]);
		expect(patches(api).map((p) => p.body)).toEqual([
			{ mediaType: "text/markdown" },
		]);
	});

	it("follows changes to the type while editing the text, and the other way round", async () => {
		let current = memo();
		mockApi(routes(() => current));
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const text = await screen.findByRole("textbox", { name: "Text" });
		const refetch = () =>
			appEvents().onEvent({ type: "project", projectId: "pr1" });
		await user.type(text, "!");
		current = { ...current, mediaType: "text/csv" };
		refetch();
		await waitFor(() => expect(typeField()).toHaveTextContent("CSV"));
		expect(text).toHaveValue("Hello!");

		await user.type(text, "{Backspace}");
		await chooseType(user, "Text");
		current = { ...current, text: "Elsewhere" };
		refetch();
		await waitFor(() => expect(text).toHaveValue("Elsewhere"));
		expect(typeField()).toHaveTextContent("Text");
		expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();
	});

	it("asks before leaving with an unsaved type", async () => {
		mockApi(routes(() => memo()));
		const { router } = await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const back = await screen.findByRole("link", { name: "Back to Research" });
		await chooseType(user, "Text");
		await user.click(back);
		expect(
			await screen.findByRole("dialog", { name: "Discard unsaved changes?" }),
		).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/p/pr1/documents/d1");
	});

	it("compares the text regardless of the kind of line breaks", async () => {
		const api = mockApi([
			...routes(() => memo({ text: "a\r\nb" })),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() => {
					const { text: _, ...rest } = memo({ name: "Memos" });
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const text = await screen.findByRole("textbox", { name: "Text" });
		expect(text).toHaveValue("a\nb");
		const save = screen.getByRole("button", { name: "Save" });
		await user.type(text, "!");
		expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();
		await user.type(text, "{Backspace}");
		expect(screen.queryByText(/Unsaved changes/)).toBeNull();
		expect(save).toBeDisabled();

		// The stored text is not rewritten along with the name.
		await user.type(screen.getByRole("textbox", { name: "Name" }), "s");
		await user.click(save);
		await waitFor(() => expect(patches(api)).toHaveLength(1));
		expect(patches(api)[0]?.body).toEqual({ name: "Memos" });
	});

	it.each([
		{ edited: "Name", other: "Text", key: "name", otherKey: "text" },
		{ edited: "Text", other: "Name", key: "text", otherKey: "name" },
	])(
		"follows changes to the other field while editing the $key",
		async ({ edited, other, key, otherKey }) => {
			let current = memo();
			const api = mockApi([
				...routes(() => current),
				[
					"PATCH",
					/^\/api\/projects\/pr1\/documents\/d1$/,
					({ body }) => {
						current = {
							...current,
							name: member(body, "name") ?? current.name,
							text: member(body, "text") ?? current.text,
						};
						const { text: _, ...rest } = current;
						return rest;
					},
				],
			]);
			await renderApp("/p/pr1/documents/d1");
			const user = userEvent.setup();
			const field = await screen.findByRole("textbox", { name: edited });
			await user.type(field, "!");
			current = { ...current, [otherKey]: "Elsewhere" };
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			const otherField = screen.getByRole("textbox", { name: other });
			await waitFor(() => expect(otherField).toHaveValue("Elsewhere"));
			await user.click(screen.getByRole("button", { name: "Save" }));
			await waitFor(() =>
				expect(screen.queryByText(/Unsaved changes/)).toBeNull(),
			);
			expect(patches(api).map((p) => p.body)).toEqual([
				{ [key]: key === "name" ? "Memo!" : "Hello!" },
			]);
			expect(otherField).toHaveValue("Elsewhere");
		},
	);

	it("keeps the edits made while saving", async () => {
		let current = memo();
		let release: () => void = () => {};
		const api = mockApi([
			...routes(() => current),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				async ({ body }) => {
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					current = {
						...current,
						name: member(body, "name") ?? current.name,
						text: member(body, "text") ?? current.text,
					};
					const { text: _, ...rest } = current;
					return rest;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const text = await screen.findByRole("textbox", { name: "Text" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await user.type(text, "!");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByRole("button", { name: "Saving…" });
		// Back to the value before this save, and another field.
		await user.type(text, "{Backspace}");
		await user.type(name, "s");
		release();
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Save" })).toBeEnabled(),
		);
		expect(text).toHaveValue("Hello");
		expect(name).toHaveValue("Memos");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(patches(api)).toHaveLength(2));
		expect(patches(api)[1]?.body).toEqual({ name: "Memos", text: "Hello" });
		release();
		await waitFor(() =>
			expect(screen.queryByText(/Unsaved changes/)).toBeNull(),
		);
	});

	it("asks before leaving with unsaved changes", async () => {
		mockApi(routes(() => memo()));
		const { router } = await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		await user.type(await screen.findByRole("textbox", { name: "Text" }), "!");
		const back = await screen.findByRole("link", { name: "Back to Research" });
		await user.click(back);
		const dialog = await screen.findByRole("dialog", {
			name: "Discard unsaved changes?",
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Keep editing" }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(router.state.location.pathname).toBe("/p/pr1/documents/d1");
		expect(screen.getByRole("textbox", { name: "Text" })).toHaveValue("Hello!");

		await user.click(back);
		await user.click(
			within(
				await screen.findByRole("dialog", { name: "Discard unsaved changes?" }),
			).getByRole("button", { name: "Discard changes" }),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/p/pr1"));
		expect(router.state.location.search).toEqual({ tab: "documents" });
		expect(
			await screen.findByRole("tab", { name: "Documents", selected: true }),
		).toBeInTheDocument();
	});

	it("tells of a failed save by the saved name, keeping the edits", async () => {
		mockApi([
			...routes(() => memo()),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() =>
					new Reply(500, { error: { code: "internal", message: "Disk full" } }),
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const name = await screen.findByRole("textbox", { name: "Name" });
		await userEvent.clear(name);
		await userEvent.type(name, "Notes");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				['Could not save the document "Memo"', "Disk full"],
			]),
		);
		expect(name).toHaveValue("Notes");
	});

	describe("left while saving", () => {
		// Saves "Hello!", edits further with `edit` and goes back to the project,
		// all before `saving` resolves.
		async function leaveWhileSaving({
			fails = false,
			edit = "",
		}: {
			fails?: boolean;
			edit?: string;
		} = {}) {
			const saving = deferred();
			let current = memo();
			mockApi([
				...routes(() => current),
				[
					"PATCH",
					/^\/api\/projects\/pr1\/documents\/d1$/,
					async ({ body }) => {
						await saving.promise;
						if (fails) {
							return new Reply(500, {
								error: { code: "internal_error", message: "boom" },
							});
						}
						current = { ...current, text: member(body, "text") ?? "" };
						const { text: _, ...rest } = current;
						return rest;
					},
				],
			]);
			const { router } = await renderApp("/p/pr1/documents/d1");
			const user = userEvent.setup();
			const text = await screen.findByRole("textbox", { name: "Text" });
			await user.type(text, "!");
			await user.click(screen.getByRole("button", { name: "Save" }));
			if (edit !== "") await user.type(text, edit);
			await user.click(
				await screen.findByRole("link", { name: "Back to Research" }),
			);
			const dialog = await screen.findByRole("dialog");
			expect(dialog).toHaveTextContent(
				"Your changes to this document are still being saved.",
			);
			const discard = within(dialog).getByRole("button", {
				name: "Discard changes",
			});
			expect(discard).toBeDisabled();
			expect(router.state.location.pathname).toBe("/p/pr1/documents/d1");
			return { router, user, text, dialog, discard, saving };
		}

		it("goes on once the changes are saved", async () => {
			const { router, saving } = await leaveWhileSaving();
			saving.resolve();
			await waitFor(() =>
				expect(router.state.location.pathname).toBe("/p/pr1"),
			);
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it.each([
			{ name: "saving fails", fails: true, edit: "", value: "Hello!" },
			{ name: "there are later edits", edit: "?", value: "Hello!?" },
			{
				name: "the text was put back to the one before",
				edit: "{Backspace}",
				value: "Hello",
			},
		])("asks about discarding when $name", async ({ value, ...options }) => {
			const { router, user, text, dialog, discard, saving } =
				await leaveWhileSaving(options);
			saving.resolve();
			await waitFor(() => expect(discard).toBeEnabled());
			expect(dialog).toHaveTextContent(
				"Your changes to this document have not been saved.",
			);
			await user.click(
				within(dialog).getByRole("button", { name: "Keep editing" }),
			);
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(router.state.location.pathname).toBe("/p/pr1/documents/d1");
			expect(text).toBeInTheDocument();
			expect(text).toHaveValue(value);
		});
	});

	it("leaves without asking when nothing changed", async () => {
		mockApi(routes(() => memo()));
		const { router } = await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const text = await screen.findByRole("textbox", { name: "Text" });
		await user.type(text, "!");
		await user.type(text, "{Backspace}");
		await user.click(
			await screen.findByRole("link", { name: "Back to Research" }),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/p/pr1"));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("shows a PDF's text read-only with a link to the file and renames it", async () => {
		const api = mockApi([
			...routes(() => pdf),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() => {
					const { text: _, ...rest } = pdf;
					return { ...rest, name: "Paper" };
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const user = userEvent.setup();
		const text = await screen.findByRole("textbox", { name: "Extracted text" });
		expect(text).toHaveValue("Page text.");
		expect(text).toHaveAttribute("readonly");
		expect(screen.queryByRole("textbox", { name: "Text" })).toBeNull();
		expect(screen.queryByRole("combobox")).toBeNull();
		expect(screen.getByText("PDF · 10 chars")).toBeInTheDocument();
		const original = screen.getByRole("link", { name: "Open original file" });
		expect(original).toHaveAttribute("href", "/api/blobs/f2");
		expect(original).toHaveAttribute("target", "_blank");

		const name = screen.getByRole("textbox", { name: "Name" });
		await user.clear(name);
		await user.type(name, "Paper");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(patches(api)).toHaveLength(1));
		expect(patches(api)[0]?.body).toEqual({ name: "Paper" });
	});

	it("tells when no text could be extracted from a PDF", async () => {
		mockApi(routes(() => ({ ...pdf, chars: 0, text: "" })));
		await renderApp("/p/pr1/documents/d1");
		expect(
			await screen.findByText(/No text could be extracted from this PDF/),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("textbox", { name: "Extracted text" }),
		).toBeNull();
		expect(
			screen.getByRole("link", { name: "Open original file" }),
		).toBeInTheDocument();
	});

	it("tells when the document does not exist", async () => {
		mockApi(
			routes(
				() =>
					new Reply(404, {
						error: { code: "not_found", message: "Document not found" },
					}),
			),
		);
		await renderApp("/p/pr1/documents/d1");
		expect(
			await screen.findByText("This document does not exist."),
		).toBeInTheDocument();
		expect(
			await screen.findByRole("link", { name: "Back to Research" }),
		).toHaveAttribute("href", "/p/pr1?tab=documents");
	});

	it.each([
		{
			status: 404,
			code: "not_found",
			notice: "This document no longer exists.",
		},
		{
			status: 400,
			code: "bad_request",
			notice: "Could not get the latest version of this document: Broken",
		},
	])(
		"keeps the edits when fetching the document again fails with $status",
		async ({ status, code, notice }) => {
			let failing = false;
			mockApi(
				routes(() =>
					failing
						? new Reply(status, { error: { code, message: "Broken" } })
						: memo(),
				),
			);
			await renderApp("/p/pr1/documents/d1");
			const user = userEvent.setup();
			const text = await screen.findByRole("textbox", { name: "Text" });
			await user.type(text, ", world");

			failing = true;
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			expect(await screen.findByRole("alert")).toHaveTextContent(notice);
			// The same element: it was not mounted again.
			expect(text).toBeInTheDocument();
			expect(text).toHaveValue("Hello, world");
			expect(text).toHaveFocus();
			expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();

			failing = false;
			appEvents().onEvent({ type: "project", projectId: "pr1" });
			await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
			expect(text).toBeInTheDocument();
			expect(text).toHaveValue("Hello, world");
		},
	);

	it("keeps the edits while a project that failed to load is fetched again", async () => {
		let failing = true;
		let release: () => void = () => {};
		const api = mockApi([
			...routes(() => memo()),
			[
				"GET",
				/^\/api\/projects\/pr1$/,
				async () => {
					if (failing) {
						return new Reply(400, {
							error: { code: "bad_request", message: "Broken" },
						});
					}
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					return research;
				},
			],
		]);
		await renderApp("/p/pr1/documents/d1");
		const text = await screen.findByRole("textbox", { name: "Text" });
		await userEvent.type(text, "!");

		failing = false;
		const fetches = () =>
			api.requests.filter((r) => r.path === "/api/projects/pr1").length;
		const before = fetches();
		appEvents().onEvent({ type: "project", projectId: "pr1" });
		await waitFor(() => expect(fetches()).toBe(before + 1));
		expect(text).toBeInTheDocument();
		release();
		expect(
			await screen.findByRole("link", { name: "Back to Research" }),
		).toBeInTheDocument();
		expect(text).toBeInTheDocument();
		expect(text).toHaveValue("Hello!");
	});

	it("only links to the project when it is in the trash", async () => {
		const api = mockApi(routes(() => memo(), { ...research, deletedAt: 5 }));
		await renderApp("/p/pr1/documents/d1");
		expect(
			await screen.findByText(/project is in the trash/),
		).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Memo" })).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open Research" })).toHaveAttribute(
			"href",
			"/p/pr1",
		);
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
		expect(api.requests.some((r) => r.method === "PATCH")).toBe(false);
	});
});
