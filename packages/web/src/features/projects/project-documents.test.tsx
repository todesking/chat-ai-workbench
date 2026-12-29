import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { project, projectDocument } from "../../test-fixtures.ts";
import {
	type ApiRequest,
	type ApiRoute,
	answerUnsaved,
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

const markdown = projectDocument.summary("d1", {
	name: "Memo",
	mediaType: "text/markdown",
	chars: 1234,
});

const scan = projectDocument.summary("d2", {
	name: "scan.pdf",
	mediaType: "application/pdf",
	chars: 0,
	editable: false,
});

function routes(documents: () => unknown[]): ApiRoute[] {
	return [
		["GET", /^\/api\/presets$/, () => []],
		[
			"GET",
			/^\/api\/projects\/pr1$/,
			() => project("pr1", { documentCount: 2 }),
		],
		[
			"GET",
			/^\/api\/projects\/pr1\/documents$/,
			() => ({ items: documents() }),
		],
	];
}

async function documentsTab() {
	const { router } = await renderApp("/p/pr1?tab=documents");
	const tab = within(
		await screen.findByRole("tabpanel", { name: "Documents" }),
	);
	return Object.assign(tab, { router });
}

function uploads(requests: ApiRequest[]) {
	return requests.filter(
		(r) =>
			r.method === "POST" && r.path === "/api/projects/pr1/documents/upload",
	);
}

describe("project documents", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("lists the documents and marks a PDF without text", async () => {
		mockApi(routes(() => [markdown, scan]));
		const tab = await documentsTab();
		const table = await tab.findByRole("table", { name: "Documents" });
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows).toHaveLength(2);
		const [memo, pdf] = rows.map((row) =>
			within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent),
		);
		expect(memo?.slice(0, 3)).toEqual(["Memo", "Markdown", "1,234 chars"]);
		expect(pdf?.slice(0, 3)).toEqual(["scan.pdf", "PDF", "No text extracted"]);
		expect(within(table).getByRole("link", { name: "Memo" })).toHaveAttribute(
			"href",
			"/p/pr1/documents/d1",
		);
		expect(tab.getByText(/cannot read them/)).toBeInTheDocument();
	});

	it("tells when there are no documents", async () => {
		mockApi(routes(() => []));
		const tab = await documentsTab();
		expect(await tab.findByText(/No documents yet/)).toBeInTheDocument();
		expect(tab.queryByText(/cannot read them/)).toBeNull();
	});

	it("uploads the files one at a time and tells which failed", async () => {
		const received: string[] = [];
		const api = mockApi([
			...routes(() => [markdown]),
			[
				"POST",
				/^\/api\/projects\/pr1\/documents\/upload$/,
				({ body }) => {
					const file = body instanceof FormData ? body.get("file") : null;
					if (!(file instanceof File)) throw new Error("no file");
					received.push(file.name);
					if (file.name === "big.txt") {
						return new Reply(413, {
							error: {
								code: "document_too_large",
								message: "The text exceeds 5 MB",
							},
						});
					}
					return projectDocument.summary(file.name, { name: file.name });
				},
			],
		]);
		const tab = await documentsTab();
		await tab.findByRole("table", { name: "Documents" });
		const listFetches = () =>
			api.requests.filter((r) => r.path === "/api/projects/pr1/documents")
				.length;
		const before = listFetches();
		await userEvent.upload(tab.getByLabelText("Files to upload"), [
			new File(["# A"], "a.md", { type: "text/markdown" }),
			new File(["b"], "big.txt", { type: "text/plain" }),
			new File(["c"], "c.txt", { type: "text/plain" }),
		]);
		await waitFor(() => expect(received).toEqual(["a.md", "big.txt", "c.txt"]));
		expect(uploads(api.requests)).toHaveLength(3);
		expect(
			await screen.findByText('Could not upload "big.txt"'),
		).toBeInTheDocument();
		expect(screen.getByText("The text exceeds 5 MB")).toBeInTheDocument();
		expect(screen.queryByText(/Could not upload "a.md"/)).toBeNull();
		expect(screen.queryByText(/Could not upload "c.txt"/)).toBeNull();
		await waitFor(() => expect(listFetches()).toBeGreaterThan(before));
		expect(
			await tab.findByRole("button", { name: "Upload" }),
		).not.toBeDisabled();
	});

	it("creates an empty text document and opens it", async () => {
		const api = mockApi([
			...routes(() => []),
			[
				"POST",
				/^\/api\/projects\/pr1\/documents$/,
				() => projectDocument.summary("new1", { name: "Notes", chars: 0 }),
			],
			[
				"GET",
				/^\/api\/projects\/pr1\/documents\/new1$/,
				() => ({
					...projectDocument.summary("new1", { name: "Notes", chars: 0 }),
					text: "",
				}),
			],
		]);
		const tab = await documentsTab();
		await userEvent.click(
			tab.getByRole("button", { name: "New text document" }),
		);
		const dialog = screen.getByRole("dialog", { name: "New text document" });
		expect(dialog).toHaveAccessibleDescription(
			/ending in \.md makes it Markdown, any other name Text/,
		);
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Create" }),
		);
		expect(within(dialog).getByText("Required")).toBeInTheDocument();
		await userEvent.type(
			within(dialog).getByRole("textbox", { name: "Name" }),
			" Notes {Enter}",
		);
		expect(
			await screen.findByRole("heading", { name: "Notes" }),
		).toBeInTheDocument();
		expect(tab.router.state.location.pathname).toBe("/p/pr1/documents/new1");
		const create = api.requests.find(
			(r) => r.method === "POST" && r.path === "/api/projects/pr1/documents",
		);
		expect(create?.body).toEqual({ name: "Notes", text: "" });
		expect(screen.getByRole("textbox", { name: "Text" })).toHaveValue("");
		expect(screen.queryByText('Document "Notes" created')).toBeNull();
	});

	it("only tells of a document created after its dialog was closed", async () => {
		const created = projectDocument.summary("new1", {
			name: "Notes",
			chars: 0,
		});
		const held = deferred();
		mockApi([
			...routes(() => [markdown]),
			[
				"POST",
				/^\/api\/projects\/pr1\/documents$/,
				async () => {
					await held.promise;
					return created;
				},
			],
			[
				"GET",
				/^\/api\/projects\/pr1\/documents\/new1$/,
				() => ({ ...created, text: "" }),
			],
		]);
		const tab = await documentsTab();
		const user = userEvent.setup();
		await user.click(tab.getByRole("button", { name: "New text document" }));
		await user.type(
			screen.getByRole("textbox", { name: "Name" }),
			"Notes{Enter}",
		);
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();

		await user.click(screen.getByRole("button", { name: "Settings" }));
		const next = screen.getByRole("dialog", { name: "Project settings" });
		const input = within(next).getByRole("textbox", { name: "Name" });
		await user.clear(input);
		await user.type(input, "Draft");
		held.resolve();
		expect(
			await screen.findByText('Document "Notes" created'),
		).toBeInTheDocument();
		expect(tab.router.state.location.pathname).toBe("/p/pr1");
		expect(next).toBeInTheDocument();
		expect(input).toHaveValue("Draft");

		await user.keyboard("{Escape}");
		await answerUnsaved("Discard changes");
		await user.click(screen.getByRole("link", { name: "Open" }));
		await waitFor(() =>
			expect(tab.router.state.location.pathname).toBe("/p/pr1/documents/new1"),
		);
	});

	it.each([
		{
			operation: "creating",
			open: "New text document",
			submit: async (dialog: HTMLElement) => {
				await userEvent.type(
					within(dialog).getByRole("textbox", { name: "Name" }),
					" Notes {Enter}",
				);
			},
			told: 'Could not create the document "Notes"',
		},
		{
			operation: "deleting",
			open: 'Delete "Memo"',
			submit: async (dialog: HTMLElement) => {
				await userEvent.click(
					within(dialog).getByRole("button", { name: "Delete document" }),
				);
			},
			told: 'Could not delete the document "Memo"',
		},
	])(
		"tells of a failure of $operation one after the dialog was closed",
		async ({ open, submit, told }) => {
			const held = deferred();
			const refuse = async () => {
				await held.promise;
				return new Reply(500, {
					error: { code: "internal", message: "Disk full" },
				});
			};
			mockApi([
				...routes(() => [markdown]),
				["POST", /^\/api\/projects\/pr1\/documents$/, refuse],
				["DELETE", /^\/api\/projects\/pr1\/documents\/d1$/, refuse],
			]);
			const tab = await documentsTab();
			await userEvent.click(await tab.findByRole("button", { name: open }));
			await submit(screen.getByRole("dialog"));
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
			held.resolve();
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
		},
	);

	it("deletes a document after confirming", async () => {
		let documents = [markdown, scan];
		const api = mockApi([
			...routes(() => documents),
			[
				"DELETE",
				/^\/api\/projects\/pr1\/documents\/d1$/,
				() => {
					documents = [scan];
					return undefined;
				},
			],
		]);
		const tab = await documentsTab();
		await userEvent.click(
			await tab.findByRole("button", { name: 'Delete "Memo"' }),
		);
		const dialog = screen.getByRole("dialog", { name: 'Delete "Memo"?' });
		expect(dialog).toHaveTextContent("deleted for good");
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Cancel" }),
		);
		expect(api.requests.filter((r) => r.method === "DELETE")).toHaveLength(0);

		await userEvent.click(tab.getByRole("button", { name: 'Delete "Memo"' }));
		await userEvent.click(
			within(screen.getByRole("dialog", { name: 'Delete "Memo"?' })).getByRole(
				"button",
				{ name: "Delete document" },
			),
		);
		await waitFor(() =>
			expect(tab.queryByRole("link", { name: "Memo" })).toBeNull(),
		);
		expect(
			api.requests.filter((r) => r.method === "DELETE").map((r) => r.path),
		).toEqual(["/api/projects/pr1/documents/d1"]);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("keeps the confirmation while no document is left, until closed", async () => {
		let documents = [markdown];
		mockApi(routes(() => documents));
		const tab = await documentsTab();
		// As another tab would change the documents.
		const setDocuments = (next: typeof documents) => {
			documents = next;
			appEvents().onEvent({ type: "project", projectId: "pr1" });
		};
		await userEvent.click(
			await tab.findByRole("button", { name: 'Delete "Memo"' }),
		);
		const dialog = screen.getByRole("dialog", { name: 'Delete "Memo"?' });
		setDocuments([]);
		expect(await tab.findByText(/No documents yet/)).toBeInTheDocument();
		expect(dialog).toBeInTheDocument();

		await userEvent.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();
		setDocuments([scan]);
		expect(
			await tab.findByRole("link", { name: "scan.pdf" }),
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it.each([
		{ name: "Memo", deleted: markdown },
		// The note about such PDFs goes away with it.
		{ name: "scan.pdf", deleted: scan },
	])(
		"leaves a dialog opened for another document while deleting $name",
		async ({ name, deleted }) => {
			const other = projectDocument.summary("d3", { name: "Other" });
			const held = deferred();
			let documents = [markdown, scan, other];
			mockApi([
				...routes(() => documents),
				[
					"DELETE",
					/^\/api\/projects\/pr1\/documents\/d\d$/,
					async () => {
						await held.promise;
						documents = documents.filter((d) => d !== deleted);
						return undefined;
					},
				],
			]);
			const tab = await documentsTab();
			await userEvent.click(
				await tab.findByRole("button", { name: `Delete "${name}"` }),
			);
			await userEvent.click(
				within(screen.getByRole("dialog")).getByRole("button", {
					name: "Delete document",
				}),
			);
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();

			await userEvent.click(
				tab.getByRole("button", { name: 'Delete "Other"' }),
			);
			const next = screen.getByRole("dialog", { name: 'Delete "Other"?' });
			held.resolve();
			await waitFor(() =>
				expect(tab.queryByRole("link", { name, hidden: true })).toBeNull(),
			);
			expect(next).toBeInTheDocument();
		},
	);
});
