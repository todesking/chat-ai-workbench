import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerationSummary } from "../../api/types.ts";
import { conversation, generation, message } from "../../test-fixtures.ts";
import {
	type ApiRequest,
	type ApiRoute,
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const detail = conversation.detail("c1", {
	messages: [
		message.user("u1", { text: "Question" }),
		message.reply("a1", { parentId: "u1", text: "Answer" }),
	],
});

const reply = (overrides: Partial<GenerationSummary> = {}) =>
	generation.summary("g1", {
		provider: "p",
		model: "model-reply",
		...overrides,
	});
const title = generation.summary("g2", {
	provider: "p",
	model: "model-title",
	purpose: "title",
	messageId: null,
});

const pages = ({ url }: ApiRequest) =>
	url.searchParams.get("cursor") === "next"
		? { items: [title], nextCursor: null }
		: { items: [reply()], nextCursor: "next" };

function mockServer(
	list: (request: ApiRequest) => unknown = () => ({
		items: [reply(), title],
		nextCursor: null,
	}),
	...more: ApiRoute[]
) {
	return mockApi([
		["GET", /^\/api\/conversations\/c1$/, () => detail],
		["GET", /^\/api\/conversations\/c1\/effective-settings$/, () => ({})],
		["GET", /^\/api\/providers$/, () => [{ id: "p", name: "Work" }]],
		["GET", /^\/api\/presets$/, () => []],
		["GET", /^\/api\/generations$/, list],
		[
			"GET",
			/^\/api\/generations\/([^/]+)$/,
			({ params: [id = ""] }) =>
				generation.snapshot(id, { messageId: id === "g1" ? "a1" : null }),
		],
		...more,
	]);
}

const listQueries = ({ requests }: ReturnType<typeof mockApi>) =>
	requests
		.filter((r) => r.path === "/api/generations")
		.map((r) => Object.fromEntries(r.url.searchParams));

async function open(path = "/c/c1") {
	const app = await renderApp(path);
	const button = await screen.findByRole("button", { name: "Generations" });
	await userEvent.click(button);
	const dialog = await screen.findByRole("dialog", { name: "Generations" });
	return { ...app, button, dialog, panel: within(dialog) };
}

async function rowOf(model: string) {
	const row = (await screen.findByText(model)).closest("tr");
	if (row === null) throw new Error(`no row for ${model}`);
	return row;
}

const details = () =>
	screen.findByRole("dialog", { name: "Generation details" });

describe("the panel of a conversation's generations", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the generations of the conversation over it", async () => {
		const api = mockServer();
		const { panel, router } = await open("/c/c1?q=answer");
		await rowOf("model-reply");
		expect(listQueries(api)).toEqual([{ conversationId: "c1", limit: "50" }]);

		const table = within(panel.getByRole("table", { name: "Generations" }));
		expect(
			table.getAllByRole("columnheader").map((cell) => cell.textContent),
		).toEqual([
			"Started",
			"Status",
			"Purpose",
			"Model",
			"Tokens",
			"Duration",
			"Attempts",
			"Output",
		]);
		expect(
			table
				.getAllByRole("row")
				.slice(1)
				.map((row) =>
					within(row)
						.getAllByRole("cell")
						.slice(1, 4)
						.map((cell) => cell.textContent),
				),
		).toEqual([
			["Complete", "Reply", "model-reply (Work)"],
			["Complete", "Title", "model-title (Work)"],
		]);
		expect(table.queryByRole("button")).toBeNull();
		expect(panel.queryByRole("combobox")).toBeNull();
		expect(panel.queryByRole("switch")).toBeNull();
		expect(panel.getByRole("link", { name: "Open in page" })).toHaveAttribute(
			"href",
			"/generations?conversationId=c1",
		);
		expect(router.state.location.href).toBe("/c/c1?q=answer");
	});

	it("gives the focus back to its button", async () => {
		mockServer();
		const { button } = await open();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(button).toHaveFocus();
	});

	it("opens a generation in place of the list and comes back to what was loaded", async () => {
		const api = mockServer(pages);
		const { panel, router } = await open();
		await rowOf("model-reply");
		await userEvent.click(panel.getByRole("button", { name: "Load more" }));
		const link = within(await rowOf("model-title")).getByRole("link");
		expect(panel.queryByRole("button", { name: "Load more" })).toBeNull();
		const scrolled = link.closest(".overflow-y-auto");
		if (scrolled === null) throw new Error("not in a scrolling container");
		scrolled.scrollTop = 120;

		await userEvent.click(link);
		const shown = within(await details());
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		expect(shown.getByText("g2")).toBeInTheDocument();
		expect(await shown.findByRole("tab", { name: "Overview" })).toBeVisible();
		expect(shown.queryByRole("table", { name: "Generations" })).toBeNull();
		expect(shown.getByRole("link", { name: "Open in page" })).toHaveAttribute(
			"href",
			"/generations/g2",
		);
		const back = shown.getByRole("button", { name: "Back to the list" });
		expect(back).toHaveFocus();
		scrolled.scrollTop = 0;

		await userEvent.click(back);
		expect(await screen.findByRole("dialog", { name: "Generations" })).toBe(
			scrolled.closest("[role=dialog]"),
		);
		expect(link).toBeVisible();
		expect(link).toHaveFocus();
		expect(scrolled.scrollTop).toBe(120);
		expect(await rowOf("model-reply")).toBeVisible();
		expect(listQueries(api).map((query) => query.cursor)).toEqual([
			undefined,
			"next",
		]);

		await userEvent.click(
			within(await rowOf("model-reply")).getByText("Complete"),
		);
		expect(within(await details()).getByText("g1")).toBeInTheDocument();
		expect(router.state.location.href).toBe("/c/c1");
		expect(router.history.length).toBe(1);
	});

	it("leaves a click for a new tab to the browser", async () => {
		mockServer();
		const { dialog } = await open();
		const link = within(await rowOf("model-reply")).getByRole("link");
		expect(link).toHaveAttribute("href", "/generations/g1");
		expect(fireEvent.click(link, { metaKey: true })).toBe(true);
		expect(dialog).toHaveAccessibleName("Generations");
	});

	it("shows a failure to load, and nothing to list", async () => {
		const held = deferred();
		let answer: unknown = new Reply(400, {
			error: { code: "invalid_request", message: "Broken" },
		});
		mockServer(async () => {
			await held.promise;
			return answer;
		});
		const { panel } = await open();
		expect(panel.getByText("Loading…")).toBeInTheDocument();
		held.resolve();
		expect(
			await panel.findByText("Could not load the generations: Broken"),
		).toHaveClass("text-destructive");
		expect(panel.queryByText("Loading…")).toBeNull();
		expect(panel.queryByRole("table")).toBeNull();

		answer = { items: [], nextCursor: null };
		appEvents().onEvent({
			type: "generation",
			id: "g1",
			conversationId: "c1",
		});
		expect(await panel.findByText("No generations.")).toBeInTheDocument();
		expect(panel.queryByText(/^Could not load/)).toBeNull();
	});

	it("follows a running generation in the list and behind the details", async () => {
		let status: GenerationSummary["status"] = "running";
		mockServer(
			() => ({ items: [reply({ status })], nextCursor: null }),
			[
				"GET",
				/^\/api\/generations\/g1$/,
				() => generation.snapshot("g1", { status }),
			],
		);
		await open();
		const change = (next: typeof status) => {
			status = next;
			appEvents().onEvent({
				type: "generation",
				id: "g1",
				conversationId: "c1",
			});
		};
		const row = await rowOf("model-reply");
		expect(within(row).getByText("Running")).toBeVisible();
		change("error");
		expect(await within(row).findByText("Failed")).toBeVisible();
		change("running");
		await userEvent.click(await within(row).findByText("Running"));

		const shown = within(await details());
		const overview = within(await shown.findByRole("tabpanel"));
		expect(overview.getByText("Running")).toBeVisible();
		change("complete");
		expect(await overview.findByText("Complete")).toBeVisible();
		await userEvent.click(
			shown.getByRole("button", { name: "Back to the list" }),
		);
		expect(await within(row).findByText("Complete")).toBeVisible();
	});

	it("closes when a message is opened or the history moves", async () => {
		mockServer();
		const { router, button } = await open();
		const openMessage = async () => {
			await userEvent.click(await rowOf("model-reply"));
			await userEvent.click(
				await screen.findByRole("link", { name: "Open message" }),
			);
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(router.state.location.href).toBe("/c/c1?m=a1");
		};
		await openMessage();
		// Now the URL is already the message's.
		await userEvent.click(button);
		await openMessage();

		await userEvent.click(button);
		await screen.findByRole("dialog", { name: "Generations" });
		router.history.back();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(button).toBeVisible();
	});
});
