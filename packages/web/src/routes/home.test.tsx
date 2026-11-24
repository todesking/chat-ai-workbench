import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, Reply, renderApp } from "../test-utils.tsx";

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const conversation = {
	id: "new1",
	title: null,
	createdAt: 1,
	updatedAt: 1,
	deletedAt: null,
	activeLeafId: null,
	defaultSettings: null,
};

const userMessage = {
	id: "u1",
	conversationId: "new1",
	parentId: null,
	role: "user",
	content: [{ type: "text", text: "Hello" }],
	status: "complete",
	generationId: null,
	createdAt: 2,
	generation: null,
};

const assistantMessage = {
	...userMessage,
	id: "a1",
	parentId: "u1",
	role: "assistant",
	content: [],
	status: "streaming",
	generationId: "g1",
	generation: {
		id: "g1",
		provider: "p",
		model: "m",
		status: "running",
		usage: null,
		finishReason: null,
		error: null,
	},
};

describe("HomePage", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("creates a conversation on the first send and opens it", async () => {
		let failMessages = true;
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => conversation],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() =>
					failMessages
						? new Reply(500, { error: { code: "internal", message: "Oops" } })
						: {
								messages: [userMessage, assistantMessage],
								generation: { id: "g1", assistantMessageId: "a1" },
							},
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() => ({
					...conversation,
					activeLeafId: "a1",
					messages: [userMessage, assistantMessage],
				}),
			],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await user.type(textbox, "Hello");
		await user.keyboard("{Control>}{Enter}{/Control}");
		expect(await screen.findByText("Oops")).toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/");
		expect(textbox).toHaveValue("Hello");

		failMessages = false;
		await user.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		expect(await screen.findByText("Hello")).toBeInTheDocument();
		expect(screen.getByText("Generating...")).toBeInTheDocument();

		const posts = api.requests.filter((r) => r.method === "POST");
		expect(posts.map((r) => r.path)).toEqual([
			"/api/conversations",
			"/api/conversations/new1/messages",
			"/api/conversations/new1/messages",
		]);
		expect(posts[1]?.body).toEqual({
			parentId: null,
			message: { role: "user", content: [{ type: "text", text: "Hello" }] },
			generate: {},
		});
	});
});
