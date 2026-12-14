import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AppEvent,
	AppEventBus,
	AppEventSchema,
	backupDatabase,
	ChatGptAuth,
	type ChatGptAuthSource,
	type Config,
	ConfigStore,
	type Db,
	GenerationRunner,
	openMemoryDatabase,
	Providers,
	resolveDataPaths,
	TITLE_REQUEST,
	type ToolRegistry,
} from "@caw/core";
import { type MockLlm, type MockLlmStream, mockLlm } from "@caw/core/testing";
import { expect } from "vitest";
import * as z from "zod";
import { type CreateAppOptions, createApp } from "./app.ts";

export const TEST_PORT = 8787;
export const TEST_HOST = `localhost:${TEST_PORT}`;

export function testConfig(): Config {
	return {
		providers: {
			mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
		},
		presets: [
			{
				id: "preset-1",
				name: "Default",
				settings: { provider: "mock", model: "model-1", system: "Be brief" },
			},
		],
		defaultPresetId: "preset-1",
	};
}

function isTitleStream(stream: MockLlmStream): boolean {
	const last = stream.request.messages.at(-1)?.content.at(-1);
	return last?.type === "text" && last.text === TITLE_REQUEST;
}

export type TestContext = {
	dataDir: string;
	store: ConfigStore;
	providers: Providers;
	db: Db;
	llm: MockLlm;
	// The next reply stream; title generations are answered automatically
	// unless `answerTitles` is false.
	nextStream(): Promise<MockLlmStream>;
	runner: GenerationRunner;
	chatgptAuth: ChatGptAuth;
	events: AppEventBus;
	config: Config;
	app: ReturnType<typeof createApp>;
	request(path: string, init?: RequestInit): Promise<Response>;
	json(method: string, path: string, body?: unknown): Promise<Response>;
	close(): Promise<void>;
};

export function createTestContext(
	options: {
		config?: Config;
		// Closed with the context (defaults to a new in-memory database).
		db?: Db;
		eventRetentionMs?: number;
		// Whether title generations are answered automatically (default true).
		answerTitles?: boolean;
		// The runner's tools (defaults to the built-in ones).
		tools?: ToolRegistry;
		app?: Partial<CreateAppOptions>;
		// Replaces the ChatGPT sign-in as the providers' token source.
		chatgptAuth?: Pick<ChatGptAuthSource, "getAccessToken" | "requestRefresh">;
		// The OAuth requests of the ChatGPT sign-in (token, revoke, JWKS).
		chatgptFetch?: typeof fetch;
	} = {},
): TestContext {
	const dataDir = mkdtempSync(join(tmpdir(), "caw-server-"));
	const config = options.config ?? testConfig();
	writeFileSync(
		join(dataDir, "config.json"),
		`${JSON.stringify(config, null, 2)}\n`,
	);
	const events = new AppEventBus({ logger: { warn: () => {} } });
	const chatgptAuth = new ChatGptAuth({
		path: resolveDataPaths({ dataDir, env: {} }).chatgptAuthPath,
		logger: { warn: () => {} },
		fetch:
			options.chatgptFetch ??
			(async (input) => {
				throw new Error(`unexpected request to ${String(input)}`);
			}),
		sleep: async () => {},
		events,
	});
	const store = ConfigStore.open({
		dataDir,
		env: {},
		watch: false,
		logger: { warn: () => {} },
	});
	store.subscribe(() => events.publish({ type: "config" }));
	const tokens = options.chatgptAuth;
	const providers = new Providers({
		config: store,
		chatgptAuth:
			tokens === undefined
				? chatgptAuth
				: {
						getAccessToken: (name) => tokens.getAccessToken(name),
						requestRefresh: (name) => tokens.requestRefresh(name),
						remove: (name) => chatgptAuth.remove(name),
					},
		events,
		env: {},
		logger: { warn: () => {} },
	});
	const db = options.db ?? openMemoryDatabase();
	const answerTitles = options.answerTitles ?? true;
	const llm = mockLlm((stream) => {
		if (answerTitles && isTitleStream(stream)) {
			stream.text("Generated title");
			stream.finish();
		}
	});
	const runner = new GenerationRunner({
		db,
		config: store,
		providers,
		streamLlm: llm.streamLlm,
		events,
		logger: { warn: () => {} },
		...(options.tools === undefined ? {} : { tools: options.tools }),
		...(options.eventRetentionMs === undefined
			? {}
			: { eventRetentionMs: options.eventRetentionMs }),
	});
	const app = createApp({
		db,
		config: store,
		providers,
		runner,
		chatgptAuth,
		events,
		backup: () => backupDatabase(db, { backupsDir: join(dataDir, "backups") }),
		port: TEST_PORT,
		logger: { warn: () => {} },
		...options.app,
	});
	const request = (path: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		if (!headers.has("host")) headers.set("host", TEST_HOST);
		return Promise.resolve(app.request(path, { ...init, headers }));
	};
	return {
		dataDir,
		store,
		providers,
		db,
		llm,
		async nextStream() {
			while (true) {
				const stream = await llm.next();
				if (!isTitleStream(stream)) return stream;
			}
		},
		runner,
		chatgptAuth,
		events,
		config,
		app,
		request,
		json: (method, path, body) =>
			request(path, {
				method,
				...(body === undefined
					? {}
					: {
							headers: { "content-type": "application/json" },
							body: JSON.stringify(body),
						}),
			}),
		async close() {
			await runner.close();
			events.close();
			db.$client.close();
			store.close();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

export type SseEvent = { id?: string; event?: string; data: string };

export function parseSse(text: string): SseEvent[] {
	const events: SseEvent[] = [];
	for (const block of text.split(/\n\n+/)) {
		if (block.trim() === "") continue;
		const event: SseEvent = { data: "" };
		const data: string[] = [];
		for (const line of block.split("\n")) {
			const colon = line.indexOf(":");
			if (colon === 0) continue;
			const field = colon === -1 ? line : line.slice(0, colon);
			const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
			if (field === "id") event.id = value;
			else if (field === "event") event.event = value;
			else if (field === "data") data.push(value);
		}
		// As in EventSource, a block without data (a comment) is no event.
		if (data.length === 0) continue;
		event.data = data.join("\n");
		events.push(event);
	}
	return events;
}

export type FollowedEvents = {
	response: Response;
	// The events sent since the last call.
	received(): Promise<AppEvent[]>;
	// Disconnects.
	close(): Promise<void>;
};

// Subscribes to GET /api/events.
export async function followEvents(
	t: Pick<TestContext, "request" | "events">,
): Promise<FollowedEvents> {
	const response = await t.request("/api/events");
	expect(response.status).toBe(200);
	if (response.body === null) throw new Error("no body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const end: AppEvent = { type: "chatgpt", provider: "end of received()" };
	return {
		response,
		async received() {
			t.events.publish(end);
			const events: AppEvent[] = [];
			while (true) {
				const { done, value } = await reader.read();
				if (done) throw new Error("the stream has ended");
				for (const { id, event, data } of parseSse(decoder.decode(value))) {
					const parsed = AppEventSchema.parse(JSON.parse(data));
					expect({ id, event }).toEqual({ event: parsed.type });
					if (JSON.stringify(parsed) === JSON.stringify(end)) return events;
					events.push(parsed);
				}
			}
		},
		close: () => reader.cancel(),
	};
}

// Reads a JSON response, checking the status and validating it against the
// API schema (so tests also check that responses match the OpenAPI spec and
// hold nothing that it leaves out).
export async function expectJson<S extends z.ZodType>(
	response: Response | Promise<Response>,
	status: number,
	schema: S,
): Promise<z.output<S>> {
	const res = await response;
	const body: unknown = await res.json();
	expect({ status: res.status, body }).toMatchObject({ status });
	const parsed = schema.parse(body);
	expect(body).toEqual(parsed);
	return parsed;
}

const IssueSchema = z.object({
	path: z.array(z.union([z.string(), z.number()])),
	code: z.string().optional(),
	message: z.string(),
});

export const TestErrorSchema = z.strictObject({
	error: z.strictObject({
		code: z.string(),
		message: z.string(),
		details: z
			.looseObject({
				target: z.string().optional(),
				issues: z.array(IssueSchema).optional(),
			})
			.optional(),
	}),
});

export async function expectError(
	response: Response | Promise<Response>,
	status: number,
	code: string,
): Promise<z.output<typeof TestErrorSchema>["error"]> {
	const { error } = await expectJson(response, status, TestErrorSchema);
	expect(error.code).toBe(code);
	return error;
}
