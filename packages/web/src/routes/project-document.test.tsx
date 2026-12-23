import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ApiRoute,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../test-utils.tsx";

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const project = {
	id: "pr1",
	name: "Research",
	presetId: null,
	instructions: null,
	createdAt: 1,
	updatedAt: 1,
	lastActivityAt: 1,
	deletedAt: null,
	documentCount: 1,
	conversationCount: 0,
};

function detail(overrides: Record<string, unknown> = {}) {
	return {
		id: "d1",
		projectId: "pr1",
		name: "Memo",
		mediaType: "text/markdown",
		fileHash: "f1",
		textHash: "f1",
		chars: 5,
		editable: true,
		createdAt: 1,
		updatedAt: 1,
		text: "Hello",
		...overrides,
	};
}

const pdf = detail({
	name: "paper.pdf",
	mediaType: "application/pdf",
	fileHash: "f2",
	textHash: "t2",
	chars: 10,
	editable: false,
	text: "Page text.",
});

function routes(
	document: () => unknown,
	shownProject: unknown = project,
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

describe("project document page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("edits and saves a text document", async () => {
		let current = detail();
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
		expect(save).toBeDisabled();
		expect(screen.getByText("Required")).toBeInTheDocument();
		await user.type(name, "Notes");
		await user.type(text, ", world");
		expect(save).toBeEnabled();
		await user.click(save);
		expect(
			await screen.findByRole("button", { name: "Saving..." }),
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

	it("sends only what changed", async () => {
		const api = mockApi([
			...routes(() => detail()),
			[
				"PATCH",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() => {
					const { text: _, ...rest } = detail({ chars: 6 });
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

	it.each([
		{ edited: "Name", other: "Text", key: "name", otherKey: "text" },
		{ edited: "Text", other: "Name", key: "text", otherKey: "name" },
	])(
		"follows changes to the other field while editing the $key",
		async ({ edited, other, key, otherKey }) => {
			let current = detail();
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
		let current = detail();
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
		await screen.findByRole("button", { name: "Saving..." });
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
		mockApi(routes(() => detail()));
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

	it("leaves without asking when nothing changed", async () => {
		mockApi(routes(() => detail()));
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
						: detail(),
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
			...routes(() => detail()),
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
					return project;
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
		const api = mockApi(routes(() => detail(), { ...project, deletedAt: 5 }));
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
