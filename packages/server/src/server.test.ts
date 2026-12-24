import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	addMessage,
	createConversation,
	createGeneration,
	DataDirInUseError,
	openDatabase,
	putBlob,
	type ToolFetch,
} from "@caw/core";
import { mockLlm } from "@caw/core/testing";
import {
	ChatGptLoginSchema,
	ConversationDetailSchema,
	ConversationSchema,
	GenerationSchema,
	PostMessagesResultSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { type RunningServer, startServer } from "./server.ts";
import { expectError, expectJson, parseSse } from "./test-helpers.ts";

let dataDir: string;
let server: RunningServer | undefined;
const warnings: string[] = [];
const logger = { warn: (message: string) => warnings.push(message) };

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "caw-server-"));
	warnings.length = 0;
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	rmSync(dataDir, { recursive: true, force: true });
});

function start(options: Parameters<typeof startServer>[0] = {}) {
	return startServer({
		dataDir,
		port: 0,
		webRoot: null,
		env: {},
		logger,
		runner: { streamLlm: mockLlm().streamLlm },
		...options,
	});
}

async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const address = probe.address();
	await new Promise<void>((resolve) => probe.close(() => resolve()));
	if (address === null || typeof address === "string") throw new Error();
	return address.port;
}

describe("startServer", () => {
	it("listens on 127.0.0.1 and serves the API", async () => {
		server = await start();
		expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
		expect(server.dataDir).toBe(dataDir);
		const res = await fetch(`${server.url}/api/health`);
		expect(await res.json()).toEqual({ status: "ok" });

		const created = await fetch(`${server.url}/api/conversations`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "persisted" }),
		});
		expect(created.status).toBe(201);
		await server.close();
		server = undefined;

		// The data survives a restart.
		server = await start();
		const list = await fetch(`${server.url}/api/conversations`);
		expect(await list.json()).toMatchObject({
			items: [{ title: "persisted" }],
		});
	});

	it("saves settings to the data directory and backs up its database", async () => {
		server = await start();
		const put = await fetch(`${server.url}/api/providers/local`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				type: "openai-compatible",
				baseURL: "http://localhost:11434/v1",
			}),
		});
		expect(put.status).toBe(200);
		expect(
			JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")),
		).toMatchObject({ providers: { local: { type: "openai-compatible" } } });

		const backup = await fetch(`${server.url}/api/backup`, { method: "POST" });
		expect(backup.status).toBe(201);
		const { path } = z.object({ path: z.string() }).parse(await backup.json());
		expect(dirname(path)).toBe(join(dataDir, "backups"));
		expect(existsSync(path)).toBe(true);
	});

	it("gives chatgpt providers the access token of their ChatGPT sign-in", async () => {
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({
				providers: { g: { type: "chatgpt" } },
				presets: [
					{ id: "p", name: "P", settings: { provider: "g", model: "gpt-x" } },
				],
				defaultPresetId: "p",
			}),
		);
		writeFileSync(
			join(dataDir, "chatgpt-auth.json"),
			JSON.stringify({
				providers: {
					g: {
						clientId: "oaiapp_1",
						subject: "user-1",
						status: "signed-in",
						idToken: "id-token",
						accessToken: "access-1",
						refreshToken: "refresh-1",
						expiresAt: Date.now() + 3_600_000,
						earliestRefreshAt: 0,
						scopes: ["chatgpt.tokens.use.direct"],
						savedAt: 0,
					},
				},
			}),
			{ mode: 0o600 },
		);
		const llm = mockLlm();
		server = await start({ runner: { streamLlm: llm.streamLlm } });
		const created = await fetch(`${server.url}/api/conversations`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "Chat" }),
		});
		const { id } = z.object({ id: z.string() }).parse(await created.json());
		const posted = await fetch(
			`${server.url}/api/conversations/${id}/messages`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					parentId: null,
					message: { role: "user", content: [{ type: "text", text: "Hi" }] },
					generate: {},
				}),
			},
		);
		expect(posted.status).toBe(201);
		const stream = await llm.next();
		expect(stream.request.provider).toEqual({
			type: "chatgpt",
			baseURL: "https://api.openai.com/v1",
			apiKey: "access-1",
		});
		stream.text("Hello");
		stream.finish();
	});

	it("gives tools the toolFetch passed to it", async () => {
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({
				providers: {
					p: { type: "openai-compatible", baseURL: "http://127.0.0.1:1/v1" },
				},
				presets: [
					{
						id: "p",
						name: "P",
						settings: { provider: "p", model: "m", tools: { web_fetch: {} } },
					},
				],
				defaultPresetId: "p",
			}),
		);
		const fetched: string[] = [];
		const toolFetch: ToolFetch = async (url) => {
			fetched.push(url);
			return new Response("local page", {
				status: 200,
				headers: { "content-type": "text/plain" },
			});
		};
		const llm = mockLlm();
		server = await start({ runner: { streamLlm: llm.streamLlm, toolFetch } });
		const created = await fetch(`${server.url}/api/conversations`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "Chat" }),
		});
		const { id } = z.object({ id: z.string() }).parse(await created.json());
		const posted = await fetch(
			`${server.url}/api/conversations/${id}/messages`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					parentId: null,
					message: { role: "user", content: [{ type: "text", text: "Hi" }] },
					generate: {},
				}),
			},
		);
		expect(posted.status).toBe(201);
		const first = await llm.next();
		// Resolves to a loopback address, which the default fetch refuses.
		first.toolCall("call_1", "web_fetch", { url: "http://localhost/page" });
		first.finish("tool-calls");
		// The tool runs before the next step starts.
		const second = await vi.waitFor(() => llm.next());
		expect(fetched).toEqual(["http://localhost/page"]);
		expect(second.request.messages.at(-1)?.content.at(-1)).toMatchObject({
			type: "tool-result",
			isError: false,
			output: { status: 200 },
		});
		second.text("Done");
		second.finish();
	});

	it("reports changes on GET /api/events and ends the streams when closed", async () => {
		writeFileSync(
			join(dataDir, "chatgpt-auth.json"),
			JSON.stringify({ providers: { g: { clientId: "oaiapp_1" } } }),
			{ mode: 0o600 },
		);
		const llm = mockLlm();
		server = await start({ runner: { streamLlm: llm.streamLlm } });
		const { url } = server;
		const send = (method: string, path: string, body?: unknown) =>
			fetch(`${url}/api${path}`, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
		const response = await fetch(`${url}/api/events`);
		if (response.body === null) throw new Error("no body");
		const reader = response.body
			.pipeThrough(new TextDecoderStream())
			.getReader();
		let received = "";
		// Rejects if the connection is cut instead of the stream being ended.
		const ended = (async () => {
			while (true) {
				const { done, value } = await reader.read();
				if (done) return;
				received += value;
			}
		})();

		const types = () => parseSse(received).map((event) => event.event);
		const expectTypes = (expected: string[]) =>
			vi.waitFor(() => expect(types()).toEqual(expected));
		const expected: string[] = [];
		await send("PUT", "/providers/g", { type: "chatgpt" });
		expected.push("config");
		await send("PUT", "/secrets/s", { value: "sk-test" });
		expected.push("config");
		await expectTypes(expected);
		await send("DELETE", "/providers/g");
		expected.push("config", "chatgpt");
		await expectTypes(expected);

		await send("PUT", "/providers/p", { type: "openai" });
		const created = await send("POST", "/conversations", {
			title: "Chat",
			defaultSettings: { provider: "p", model: "m" },
		});
		expected.push("config", "conversation");
		const { id } = z.object({ id: z.string() }).parse(await created.json());
		const posted = await send("POST", `/conversations/${id}/messages`, {
			parentId: null,
			message: { role: "user", content: [{ type: "text", text: "Hi" }] },
			generate: {},
		});
		expect(posted.status).toBe(201);
		expected.push("generation", "conversation");
		await expectTypes(expected);

		// Both the event stream and the reply are still open.
		await server.close();
		server = undefined;
		await ended;
	});

	it("redirects the ChatGPT sign-in to the port it listens on", async () => {
		server = await start();
		await fetch(`${server.url}/api/providers/g`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ type: "chatgpt" }),
		});
		const { authorizeUrl } = await expectJson(
			fetch(`${server.url}/api/providers/g/chatgpt/login`, { method: "POST" }),
			200,
			ChatGptLoginSchema,
		);
		expect(new URL(authorizeUrl).searchParams.get("redirect_uri")).toBe(
			`http://127.0.0.1:${server.port}/auth/callback`,
		);
	});

	it("rejects requests with a foreign Host", async () => {
		server = await start();
		const port = server.port;
		const status = (host: string) =>
			new Promise<number | undefined>((resolve, reject) => {
				const req = request(
					{ host: "127.0.0.1", port, path: "/api/health", headers: { host } },
					(res) => {
						res.resume();
						resolve(res.statusCode);
					},
				);
				req.on("error", reject);
				req.end();
			});
		expect(await status(`evil.example:${port}`)).toBe(403);
		expect(await status(`localhost:${port}`)).toBe(200);
	});

	it("uses the port from config.json unless --port is given", async () => {
		// The default port (8787) is covered by serverPort's tests; binding it
		// here would fail whenever a dev server is running.
		const port = await freePort();
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({ server: { port }, providers: {}, presets: [] }),
		);
		server = await start({ port: undefined });
		expect(server.port).toBe(port);
		await server.close();
		server = undefined;

		server = await start({ port: 0 });
		expect(server.port).not.toBe(port);
	});

	it("marks generations interrupted by a previous shutdown as errors", async () => {
		const database = openDatabase({ dataDir });
		const conversationId = createConversation(database.db).id;
		const user = addMessage(database.db, {
			conversationId,
			parentId: null,
			role: "user",
			content: [{ type: "text", text: "hi" }],
		});
		const generation = createGeneration(database.db, {
			conversationId,
			purpose: "reply",
			settings: { provider: "p", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [user.id],
		});
		addMessage(database.db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [{ type: "text", text: "partial" }],
			generationId: generation.id,
		});
		database.close();

		server = await start();
		const recovered = await expectJson(
			fetch(`${server.url}/api/generations/${generation.id}`),
			200,
			GenerationSchema,
		);
		expect(recovered.status).toBe("error");
		expect(recovered.error?.code).toBe("interrupted");
	});

	it("deletes the blobs nothing refers to", async () => {
		const database = openDatabase({ dataDir });
		const used = putBlob(database.db, {
			data: new TextEncoder().encode("used"),
			mediaType: "text/plain",
		});
		const unused = putBlob(database.db, {
			data: new TextEncoder().encode("unused"),
			mediaType: "text/plain",
		});
		addMessage(database.db, {
			conversationId: createConversation(database.db).id,
			parentId: null,
			role: "user",
			content: [{ type: "file", blobHash: used, mediaType: "text/plain" }],
		});
		database.close();

		server = await start();

		expect((await fetch(`${server.url}/api/blobs/${used}`)).status).toBe(200);
		expect((await fetch(`${server.url}/api/blobs/${unused}`)).status).toBe(404);
	});

	it("fails when the port is taken and releases resources", async () => {
		server = await start();
		const { port } = server;
		const otherDir = mkdtempSync(join(tmpdir(), "caw-server-"));
		try {
			await expect(start({ dataDir: otherDir, port })).rejects.toThrow(
				/EADDRINUSE/,
			);
			const other = await start({ dataDir: otherDir });
			await other.close();
		} finally {
			rmSync(otherDir, { recursive: true, force: true });
		}
	});

	it("releases the data directory when the database cannot be opened", async () => {
		const dbPath = join(dataDir, "db.sqlite");
		writeFileSync(dbPath, "not a database".repeat(100));
		await expect(start()).rejects.toThrow(/not a database/);
		rmSync(dbPath);
		server = await start();
	});

	it("refuses a data directory in use and leaves its running generation alone", async () => {
		const llm = mockLlm();
		server = await start({ runner: { streamLlm: llm.streamLlm } });
		const { port, url } = server;
		const send = (method: string, path: string, body: unknown) =>
			fetch(`${url}/api${path}`, {
				method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		await send("PUT", "/providers/p", { type: "openai" });
		const { id } = await expectJson(
			send("POST", "/conversations", {
				title: "Chat",
				defaultSettings: { provider: "p", model: "m" },
			}),
			201,
			ConversationSchema,
		);
		const { generation } = await expectJson(
			send("POST", `/conversations/${id}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Hi" }] },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		if (generation === null) throw new Error("no generation");
		const current = () =>
			expectJson(
				fetch(`${url}/api/generations/${generation.id}`),
				200,
				GenerationSchema,
			);
		const stream = await llm.next();
		stream.text("Before. ");

		await expect(start({ port })).rejects.toThrow(DataDirInUseError);
		await expect(start({ port: 0 })).rejects.toThrow(DataDirInUseError);
		expect((await current()).status).toBe("running");

		stream.text("After.");
		stream.finish();
		await vi.waitFor(async () =>
			expect((await current()).status).toBe("complete"),
		);
		const { messages } = await expectJson(
			fetch(`${url}/api/conversations/${id}`),
			200,
			ConversationDetailSchema,
		);
		expect(
			messages.find((m) => m.id === generation.messageId)?.content,
		).toEqual([
			{ type: "text", text: "Before. " },
			{ type: "text", text: "After." },
		]);
	});

	it("serves the API only when the web app is not built", async () => {
		server = await start({ webRoot: join(dataDir, "missing-dist") });
		expect(warnings.join("\n")).toContain("Web app not found");
		await expectError(fetch(`${server.url}/`), 404, "not_found");
	});
});
