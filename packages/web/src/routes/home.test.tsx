import { act, screen, waitFor, within } from "@testing-library/react";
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
	running: false,
	unseenResult: null,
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
	aside: null,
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
		vi.useRealTimers();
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

	it("sends settings changes based on the default preset with the first message", async () => {
		const api = mockApi([
			[
				"GET",
				/^\/api\/config\/app$/,
				() => ({
					defaultPresetId: "p1",
					titleGeneration: null,
					ui: { submitKey: "mod+enter" },
				}),
			],
			[
				"GET",
				/^\/api\/presets$/,
				() => [
					{
						id: "p1",
						name: "Default",
						settings: { provider: "p", model: "m", system: "Hi" },
					},
				],
			],
			["GET", /^\/api\/providers$/, () => []],
			["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
			["POST", /^\/api\/conversations$/, () => conversation],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", assistantMessageId: "a1" },
				}),
			],
		]);
		await renderApp("/");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Default");
		await user.click(
			screen.getByRole("button", { name: "Generation settings" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		await user.clear(await dialog.findByLabelText("System prompt"));
		await user.click(dialog.getByRole("button", { name: "Apply" }));
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Default(modified)");

		await user.type(
			screen.getByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() =>
			expect(
				api.requests.find((r) => r.path === "/api/conversations/new1/messages")
					?.body,
			).toEqual({
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Hello" }] },
				generate: { settings: { system: null } },
			}),
		);
	});

	it("polls for the title when the reply is done by the time the new conversation is fetched", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let title: string | null = null;
		const api = mockApi([
			["POST", /^\/api\/conversations$/, () => conversation],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", assistantMessageId: "a1" },
				}),
			],
			[
				"GET",
				/^\/api\/conversations\/new1$/,
				() => ({
					...conversation,
					title,
					activeLeafId: "a1",
					messages: [
						userMessage,
						{
							...assistantMessage,
							content: [{ type: "text", text: "Quick reply" }],
							status: "complete",
							generation: {
								...assistantMessage.generation,
								status: "complete",
								finishReason: "stop",
							},
						},
					],
				}),
			],
		]);
		const { router } = await renderApp("/");
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await user.type(
			await screen.findByRole("textbox", { name: "Message" }),
			"Hello{Control>}{Enter}{/Control}",
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		expect(await screen.findByText("Quick reply")).toBeInTheDocument();
		const detailCalls = () =>
			api.requests.filter((r) => r.path === "/api/conversations/new1").length;
		const before = detailCalls();

		title = "Generated title";
		await vi.advanceTimersByTimeAsync(2500);
		expect(
			await screen.findByRole("heading", { name: "Generated title" }),
		).toBeInTheDocument();
		expect(detailCalls()).toBeGreaterThan(before);
	});

	it("keeps the unsent text across pages until it is sent", async () => {
		mockApi([
			["POST", /^\/api\/conversations$/, () => conversation],
			[
				"POST",
				/^\/api\/conversations\/new1\/messages$/,
				() => ({
					messages: [userMessage, assistantMessage],
					generation: { id: "g1", assistantMessageId: "a1" },
				}),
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
		const message = () => screen.getByRole("textbox", { name: "Message" });
		const openHome = async () => {
			await act(() => router.navigate({ to: "/" }));
			expect(
				await screen.findByRole("heading", { name: "New chat" }),
			).toBeInTheDocument();
		};
		await user.type(
			await screen.findByRole("textbox", { name: "Message" }),
			"Hello",
		);

		await act(() =>
			router.navigate({
				to: "/c/$conversationId",
				params: { conversationId: "new1" },
			}),
		);
		expect(await screen.findByText("Generating...")).toBeInTheDocument();
		expect(message()).toHaveValue("");
		await openHome();
		expect(message()).toHaveValue("Hello");

		await user.keyboard("{Control>}{Enter}{/Control}");
		await waitFor(() => expect(router.state.location.pathname).toBe("/c/new1"));
		await openHome();
		expect(message()).toHaveValue("");
	});

	it("tells when there is no default preset", async () => {
		mockApi([["GET", /^\/api\/presets$/, () => []]]);
		await renderApp("/");
		expect(
			await screen.findByText("No default preset is set"),
		).toBeInTheDocument();
	});
});
