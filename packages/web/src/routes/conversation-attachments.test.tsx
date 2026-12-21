import type { FilePart } from "@caw/core/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationDetail, Message } from "../lib/api-types.ts";
import { type ApiRoute, mockApi, Reply, renderApp } from "../test-utils.tsx";

vi.mock("../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

function hashOf(name: string): string {
	return [...name]
		.map((char) => char.charCodeAt(0).toString(16))
		.join("")
		.padEnd(64, "0")
		.slice(0, 64);
}

function filePart(name: string, mediaType: string): FilePart {
	return { type: "file", blobHash: hashOf(name), mediaType, filename: name };
}

function user(
	id: string,
	parentId: string | null,
	content: Message["content"],
	at: number,
): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "user",
		content,
		createdAt: at,
		aside: null,
		importedModel: null,
		generation: null,
	};
}

function assistant(
	id: string,
	parentId: string,
	at: number,
	status: "complete" | "running" = "complete",
): Message {
	return {
		id,
		conversationId: "c1",
		parentId,
		role: "assistant",
		content:
			status === "running" ? [] : [{ type: "text", text: `Reply ${id}` }],
		createdAt: at,
		aside: null,
		importedModel: null,
		generation: {
			id: `g-${id}`,
			provider: "p",
			model: "model-x",
			status,
			usage: null,
			finishReason: null,
			error: null,
		},
	};
}

function conversation(messages: Message[]): ConversationDetail {
	return {
		id: "c1",
		title: "Chat",
		createdAt: 1,
		updatedAt: 1,
		deletedAt: null,
		projectId: null,
		source: null,
		running: false,
		unseenResult: null,
		activeLeafId: messages.at(-1)?.id ?? null,
		defaultSettings: null,
		messages,
	};
}

// Answers uploads with the blob of the file's name, after `gate` resolves
// when given.
function uploadRoute(gate?: Promise<void>): ApiRoute {
	return [
		"POST",
		/^\/api\/blobs$/,
		async ({ body }) => {
			await gate;
			if (!(body instanceof FormData)) throw new Error("not a form");
			const file = body.get("file");
			if (!(file instanceof File)) throw new Error("no file");
			if (file.name === "broken.png") {
				return new Reply(415, {
					error: {
						code: "unsupported_media_type",
						message: "Unsupported attachment type",
					},
				});
			}
			return {
				hash: hashOf(file.name),
				mediaType: file.type,
				size: file.size,
				filename: file.name,
			};
		},
	];
}

function postRoute(): ApiRoute {
	return [
		"POST",
		/^\/api\/conversations\/c1\/messages$/,
		({ body }) => {
			const content =
				typeof body === "object" &&
				body !== null &&
				"message" in body &&
				typeof body.message === "object" &&
				body.message !== null &&
				"content" in body.message &&
				Array.isArray(body.message.content)
					? body.message.content
					: [];
			return {
				messages: [
					user("u2", "a1", content, 3),
					assistant("a2", "u2", 3, "running"),
				],
				generation: { id: "g-a2", messageId: "a2" },
			};
		},
	];
}

function image(name: string): File {
	return new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
}

function postedBody(api: ReturnType<typeof mockApi>) {
	return api.requests.find(
		(r) => r.method === "POST" && r.path === "/api/conversations/c1/messages",
	)?.body;
}

const initial = () =>
	conversation([
		user("u1", null, [{ type: "text", text: "Question" }], 1),
		assistant("a1", "u1", 2),
	]);

describe("attachments", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("sends the attached files before the text, without the removed ones", async () => {
		const api = mockApi([
			["GET", /^\/api\/conversations\/c1$/, initial],
			uploadRoute(),
			postRoute(),
		]);
		await renderApp("/c/c1");
		const u = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		const notes = new File(["# Notes"], "notes.md", { type: "text/markdown" });
		await u.upload(screen.getByLabelText("Files to attach"), [
			image("a.png"),
			notes,
			image("b.png"),
		]);
		const list = await screen.findByRole("list", {
			name: "Attachments to send",
		});
		await waitFor(() =>
			expect(within(list).getAllByRole("listitem")).toHaveLength(3),
		);
		await waitFor(() =>
			expect(list.querySelectorAll("[aria-busy=true]")).toHaveLength(0),
		);
		expect(list.querySelector("img")?.getAttribute("src")).toBe(
			`/api/blobs/${hashOf("a.png")}`,
		);
		await u.click(within(list).getByRole("button", { name: "Remove b.png" }));
		await u.type(textbox, "Look");
		await u.click(screen.getByRole("button", { name: "Send" }));

		await waitFor(() =>
			expect(postedBody(api)).toEqual({
				parentId: "a1",
				message: {
					role: "user",
					content: [
						filePart("a.png", "image/png"),
						filePart("notes.md", "text/markdown"),
						{ type: "text", text: "Look" },
					],
				},
				generate: {},
			}),
		);
		expect(api.requests.filter((r) => r.path === "/api/blobs")).toHaveLength(3);
		// The composer is emptied and the message shows its files.
		await waitFor(() =>
			expect(
				screen.queryByRole("list", { name: "Attachments to send" }),
			).toBeNull(),
		);
		const sent = (await screen.findByText("Look")).closest("article");
		if (sent === null) throw new Error("no article");
		const thumbnail = within(sent).getByRole("img", { name: "a.png" });
		expect(thumbnail).toHaveAttribute("src", `/api/blobs/${hashOf("a.png")}`);
		expect(thumbnail.closest("a")).toHaveAttribute("target", "_blank");
		expect(
			within(sent).getByRole("link", { name: "notes.md" }),
		).toHaveAttribute("href", `/api/blobs/${hashOf("notes.md")}`);
	});

	it("sends attachments without text", async () => {
		const api = mockApi([
			["GET", /^\/api\/conversations\/c1$/, initial],
			uploadRoute(),
			postRoute(),
		]);
		await renderApp("/c/c1");
		const u = userEvent.setup();
		await screen.findByRole("textbox", { name: "Message" });
		const send = screen.getByRole("button", { name: "Send" });
		expect(send).toBeDisabled();
		await u.upload(screen.getByLabelText("Files to attach"), image("a.png"));
		await waitFor(() => expect(send).toBeEnabled());
		await u.click(send);

		await waitFor(() =>
			expect(postedBody(api)).toEqual({
				parentId: "a1",
				message: { role: "user", content: [filePart("a.png", "image/png")] },
				generate: {},
			}),
		);
	});

	it("cannot send while uploading and drops a failed upload with a toast", async () => {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		mockApi([
			["GET", /^\/api\/conversations\/c1$/, initial],
			uploadRoute(gate),
		]);
		await renderApp("/c/c1");
		const u = userEvent.setup();
		const textbox = await screen.findByRole("textbox", { name: "Message" });
		await u.type(textbox, "Look");
		const send = screen.getByRole("button", { name: "Send" });
		expect(send).toBeEnabled();
		await u.upload(screen.getByLabelText("Files to attach"), [
			image("a.png"),
			image("broken.png"),
		]);
		expect(send).toBeDisabled();
		release();
		expect(
			await screen.findByText('Could not attach "broken.png"'),
		).toBeInTheDocument();
		await waitFor(() => expect(send).toBeEnabled());
		const list = screen.getByRole("list", { name: "Attachments to send" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(1);
		expect(within(list).getByText("a.png")).toBeInTheDocument();
	});

	it("keeps the original message's attachments when editing", async () => {
		const api = mockApi([
			[
				"GET",
				/^\/api\/conversations\/c1$/,
				() =>
					conversation([
						user(
							"u1",
							null,
							[
								filePart("a.png", "image/png"),
								filePart("doc.pdf", "application/pdf"),
								{ type: "text", text: "Question" },
							],
							1,
						),
						assistant("a1", "u1", 2),
					]),
			],
			uploadRoute(),
			[
				"POST",
				/^\/api\/conversations\/c1\/messages$/,
				() => ({
					messages: [
						user("u1b", null, [{ type: "text", text: "Edited" }], 3),
						assistant("a1b", "u1b", 3, "running"),
					],
					generation: { id: "g-a1b", messageId: "a1b" },
				}),
			],
		]);
		await renderApp("/c/c1");
		const u = userEvent.setup();
		const question = (await screen.findByText("Question")).closest("article");
		if (question === null) throw new Error("no article");
		expect(within(question).getByRole("img", { name: "a.png" })).toBeVisible();
		await u.click(within(question).getByRole("button", { name: "Edit" }));
		const editor = await screen.findByRole("textbox", { name: "Edit message" });
		const list = within(question).getByRole("list", {
			name: "Attachments to send",
		});
		expect(within(list).getByText("a.png")).toBeInTheDocument();
		expect(within(list).getByText("doc.pdf")).toBeInTheDocument();
		await u.click(within(list).getByRole("button", { name: "Remove doc.pdf" }));
		await u.upload(
			within(question).getByLabelText("Files to attach"),
			image("c.png"),
		);
		await waitFor(() =>
			expect(within(list).getAllByRole("listitem")).toHaveLength(2),
		);
		await u.clear(editor);
		await u.type(editor, "Edited");
		await waitFor(() =>
			expect(list.querySelectorAll("[aria-busy=true]")).toHaveLength(0),
		);
		await u.click(within(question).getByRole("button", { name: "Send" }));

		await waitFor(() =>
			expect(postedBody(api)).toEqual({
				parentId: null,
				message: {
					role: "user",
					content: [
						filePart("a.png", "image/png"),
						filePart("c.png", "image/png"),
						{ type: "text", text: "Edited" },
					],
				},
				generate: {},
			}),
		);
	});
});
