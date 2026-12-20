import type { GenerationEventData } from "@caw/core/shared";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail, Message } from "../lib/api-types.ts";
import type { GenerationStreamHandlers } from "../lib/generation-stream.ts";
import { appEvents, mockApi, renderApp } from "../test-utils.tsx";

const streams = vi.hoisted(() => ({
	handlers: new Map<string, GenerationStreamHandlers>(),
}));

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: (id: string, handlers: GenerationStreamHandlers) => {
		streams.handlers.set(id, handlers);
		return () => {};
	},
}));

const finished: GenerationEventData = {
	type: "finished",
	finishReason: "stop",
	usage: null,
	content: [{ type: "text", text: "Done" }],
};

function finish(generationId: string) {
	const handlers = streams.handlers.get(generationId);
	if (handlers === undefined)
		throw new Error(`not subscribed: ${generationId}`);
	handlers.onEvent({ ...finished, seq: 1 });
	handlers.onEnd("terminal");
}

const question: Message = {
	id: "u1",
	conversationId: "c1",
	parentId: null,
	role: "user",
	content: [{ type: "text", text: "Question" }],
	createdAt: 1,
	aside: null,
	importedModel: null,
	generation: null,
};

function reply(status: "running" | "complete"): Message {
	return {
		id: "a1",
		conversationId: "c1",
		parentId: "u1",
		role: "assistant",
		content: [{ type: "text", text: status === "complete" ? "Done" : "" }],
		createdAt: 2,
		aside: null,
		importedModel: null,
		generation: {
			id: "g1",
			provider: "p",
			model: "m",
			status,
			usage: null,
			finishReason: null,
			error: null,
		},
	};
}

function conversation(
	id: string,
	status: "running" | "complete",
): ConversationDetail {
	return {
		id,
		title: `Chat ${id}`,
		createdAt: 1,
		updatedAt: 1,
		deletedAt: null,
		projectId: null,
		source: null,
		running: status === "running",
		unseenResult: null,
		activeLeafId: "a1",
		defaultSettings: null,
		messages: [question, reply(status)],
	};
}

let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
	visibility = state;
	document.dispatchEvent(new Event("visibilitychange"));
}

describe("marking a conversation as seen", () => {
	beforeEach(() => {
		streams.handlers.clear();
		visibility = "visible";
		vi.spyOn(document, "visibilityState", "get").mockImplementation(
			() => visibility,
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("marks the conversation seen when the page opens and on switching", async () => {
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations\/(c1|c2)$/,
				({ params }) => conversation(params[0] ?? "", "complete"),
			],
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [conversation("c2", "complete")],
					nextCursor: null,
				}),
			],
		]);
		await renderApp("/c/c1");
		await screen.findByRole("heading", { name: "Chat c1" });
		await waitFor(() => expect(api.seen).toEqual(["c1"]));

		await userEvent.click(screen.getByRole("link", { name: "Chat c2" }));
		await screen.findByRole("heading", { name: "Chat c2" });
		await waitFor(() => expect(api.seen).toEqual(["c1", "c2"]));
	});

	it("marks it seen again when a reply ends while the page is visible", async () => {
		let detail = conversation("c1", "running");
		const api = mockApi([["GET", /^\/api\/conversations\/c1$/, () => detail]]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.handlers.has("g1")).toBe(true));
		await waitFor(() => expect(api.seen).toEqual(["c1"]));
		const listFetches = () =>
			api.requests.filter((r) => r.path === "/api/conversations").length;
		const before = listFetches();

		detail = conversation("c1", "complete");
		act(() => finish("g1"));
		await waitFor(() => expect(api.seen).toEqual(["c1", "c1"]));
		await waitFor(() => expect(listFetches()).toBeGreaterThan(before));
	});

	it("marks it seen when events bring a reply that was never seen running", async () => {
		let detail = conversation("c1", "complete");
		const api = mockApi([["GET", /^\/api\/conversations\/c1$/, () => detail]]);
		await renderApp("/c/c1");
		await screen.findByRole("heading", { name: "Chat c1" });
		await waitFor(() => expect(api.seen).toEqual(["c1"]));

		for (const title of ["First", "Second"]) {
			const before = api.seen.length;
			detail = { ...detail, title, unseenResult: "complete" };
			appEvents().onEvent({ type: "conversation", id: "c1", detail: true });
			await screen.findByRole("heading", { name: title });
			await waitFor(() => expect(api.seen).toHaveLength(before + 1));
		}
	});

	it("waits until the page is visible again when a reply ends in the background", async () => {
		let detail = conversation("c1", "running");
		const api = mockApi([["GET", /^\/api\/conversations\/c1$/, () => detail]]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.handlers.has("g1")).toBe(true));
		await waitFor(() => expect(api.seen).toEqual(["c1"]));

		const detailFetches = () =>
			api.requests.filter((r) => r.path === "/api/conversations/c1").length;
		const before = detailFetches();

		act(() => setVisibility("hidden"));
		detail = conversation("c1", "complete");
		act(() => finish("g1"));
		await waitFor(() => expect(detailFetches()).toBeGreaterThan(before));
		await waitFor(() =>
			expect(
				screen.getByRole("article", { name: "Assistant message" }),
			).not.toHaveTextContent("Generating"),
		);
		expect(api.seen).toEqual(["c1"]);

		act(() => setVisibility("visible"));
		await waitFor(() => expect(api.seen).toEqual(["c1", "c1"]));
		act(() => setVisibility("hidden"));
		act(() => setVisibility("visible"));
		expect(api.seen).toEqual(["c1", "c1"]);
	});
});
