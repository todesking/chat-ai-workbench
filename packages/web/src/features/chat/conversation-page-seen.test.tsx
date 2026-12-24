import type { GenerationEventData } from "@caw/shared";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversation, message } from "../../test-fixtures.ts";
import { streams } from "../../test-generation-streams.ts";
import { appEvents, mockApi, renderApp } from "../../test-utils.tsx";

vi.mock(
	"../../api/generation-stream.ts",
	() => import("../../test-generation-streams.ts"),
);

const finished: GenerationEventData = {
	type: "finished",
	finishReason: "stop",
	usage: null,
	content: [{ type: "text", text: "Done" }],
};

function finish(generationId: string) {
	streams.emit(generationId, finished);
}

function chat(id: string, status: "running" | "complete") {
	return conversation.detail(id, {
		title: `Chat ${id}`,
		running: status === "running",
		messages: [
			message.user("u1", { text: "Question" }),
			message.reply("a1", {
				parentId: "u1",
				text: status === "complete" ? "Done" : "",
				generation: { id: "g1", status },
			}),
		],
	});
}

let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
	visibility = state;
	document.dispatchEvent(new Event("visibilitychange"));
}

describe("marking a conversation as seen", () => {
	beforeEach(() => {
		streams.reset();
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
				({ params }) => chat(params[0] ?? "", "complete"),
			],
			[
				"GET",
				/^\/api\/conversations$/,
				() => ({
					items: [chat("c2", "complete")],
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
		let detail = chat("c1", "running");
		const api = mockApi([["GET", /^\/api\/conversations\/c1$/, () => detail]]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.has("g1")).toBe(true));
		await waitFor(() => expect(api.seen).toEqual(["c1"]));
		const listFetches = () =>
			api.requests.filter((r) => r.path === "/api/conversations").length;
		const before = listFetches();

		detail = chat("c1", "complete");
		act(() => finish("g1"));
		await waitFor(() => expect(api.seen).toEqual(["c1", "c1"]));
		await waitFor(() => expect(listFetches()).toBeGreaterThan(before));
	});

	it("marks it seen when events bring a reply that was never seen running", async () => {
		let detail = chat("c1", "complete");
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
		let detail = chat("c1", "running");
		const api = mockApi([["GET", /^\/api\/conversations\/c1$/, () => detail]]);
		await renderApp("/c/c1");
		await waitFor(() => expect(streams.has("g1")).toBe(true));
		await waitFor(() => expect(api.seen).toEqual(["c1"]));

		const detailFetches = () =>
			api.requests.filter((r) => r.path === "/api/conversations/c1").length;
		const before = detailFetches();

		act(() => setVisibility("hidden"));
		detail = chat("c1", "complete");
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
