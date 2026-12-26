import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AppEventBus,
	ChatGptAuth,
	ConfigStore,
	createOperations,
	type Db,
	GenerationRunner,
	Providers,
	resolveDataPaths,
} from "@caw/core";
import {
	backupDatabase,
	type ChatGptAuthSource,
	type MockLlm,
	type MockLlmStream,
	mockLlm,
	openMemoryDatabase,
	TITLE_REQUEST,
	type ToolRegistry,
	type UnusedBlobs,
} from "@caw/core/testing";
import { type AppEvent, AppEventSchema, type Config } from "@caw/shared";
import { expect } from "vitest";
import * as z from "zod";
import { type CreateAppOptions, createApp } from "./app.ts";
import { COMMON_ERRORS } from "./router.ts";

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
	unusedBlobs: UnusedBlobs;
	chatgptAuth: ChatGptAuth;
	events: AppEventBus;
	config: Config;
	// What was logged so far.
	warnings: string[];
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
	const warnings: string[] = [];
	const logger = { warn: (message: string) => void warnings.push(message) };
	const events = new AppEventBus({ logger });
	const chatgptAuth = new ChatGptAuth({
		path: resolveDataPaths({ dataDir, env: {} }).chatgptAuthPath,
		logger,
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
		logger,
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
		logger,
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
		logger,
		...(options.tools === undefined ? {} : { tools: options.tools }),
		...(options.eventRetentionMs === undefined
			? {}
			: { eventRetentionMs: options.eventRetentionMs }),
	});
	const { conversations, projects, unusedBlobs } = createOperations({
		db,
		config: store,
		events,
		runner,
		logger,
	});
	const app = createApp({
		db,
		config: store,
		providers,
		runner,
		conversations,
		projects,
		chatgptAuth,
		events,
		backup: () => backupDatabase(db, { backupsDir: join(dataDir, "backups") }),
		port: TEST_PORT,
		logger,
		...options.app,
	});
	const send = (path: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		if (!headers.has("host")) headers.set("host", TEST_HOST);
		return Promise.resolve(app.request(path, { ...init, headers }));
	};
	// Fails the request when its error response is not declared for the
	// route in the OpenAPI document.
	const request = async (path: string, init: RequestInit = {}) => {
		const response = await send(path, init);
		if (response.status < 400 || init.method === "HEAD") return response;
		declared ??= send("/api/openapi.json").then(async (res) =>
			declaredErrors(await res.json()),
		);
		const problem = undeclaredError(
			await declared,
			init.method ?? "GET",
			new URL(path, "http://localhost").pathname,
			response.status,
			await errorBody(response),
		);
		if (problem !== undefined) throw new Error(problem);
		return response;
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
		unusedBlobs,
		chatgptAuth,
		events,
		config,
		warnings,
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

// The error codes the OpenAPI document declares for a request, by status.
export type DeclaredErrors = (
	method: string,
	path: string,
) => ReadonlyMap<number, ReadonlySet<string>>;

let declared: Promise<DeclaredErrors> | undefined;

const ErrorResponseDocSchema = z.looseObject({
	content: z.looseObject({
		"application/json": z.looseObject({
			schema: z.looseObject({
				properties: z.looseObject({
					error: z.looseObject({
						properties: z.looseObject({
							code: z.looseObject({ enum: z.array(z.string()) }),
						}),
					}),
				}),
			}),
		}),
	}),
});

const OpenApiPathsSchema = z.looseObject({
	paths: z.record(
		z.string(),
		z.record(
			z.string(),
			z.looseObject({ responses: z.record(z.string(), z.unknown()) }),
		),
	),
});

function codeSets(
	entries: Iterable<[number, Iterable<string>]>,
): Map<number, Set<string>> {
	return new Map(
		[...entries].map(([status, codes]) => [status, new Set(codes)]),
	);
}

// Requests no route handles get the common errors or 404 not_found.
const UNROUTED_ERRORS = codeSets([
	...Object.entries(COMMON_ERRORS).map(
		([status, codes]): [number, readonly string[]] => [Number(status), codes],
	),
	[404, ["not_found"]],
]);

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pathPattern(template: string): RegExp {
	const parts = template.split(/\{[^}]+\}/).map((part) => escapeRegExp(part));
	return new RegExp(`^${parts.join("[^/]+")}$`);
}

export function declaredErrors(document: unknown): DeclaredErrors {
	const routes = Object.entries(
		OpenApiPathsSchema.parse(document).paths,
	).flatMap(([template, operations]) =>
		Object.entries(operations).map(([method, operation]) => ({
			method: method.toUpperCase(),
			pattern: pathPattern(template),
			errors: codeSets(
				Object.entries(operation.responses).flatMap(
					([status, response]): [number, string[]][] => {
						const parsed = ErrorResponseDocSchema.safeParse(response);
						return parsed.success
							? [
									[
										Number(status),
										parsed.data.content["application/json"].schema.properties
											.error.properties.code.enum,
									],
								]
							: [];
					},
				),
			),
		})),
	);
	return (method, path) =>
		routes.find(
			(route) =>
				route.method === method.toUpperCase() && route.pattern.test(path),
		)?.errors ?? UNROUTED_ERRORS;
}

async function errorBody(response: Response): Promise<unknown> {
	const text = await response.clone().text();
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

const ErrorEnvelopeSchema = z.object({ error: z.object({ code: z.string() }) });

// Why an error response is not one the OpenAPI document declares for the
// request, or undefined when it is.
export function undeclaredError(
	declared: DeclaredErrors,
	method: string,
	path: string,
	status: number,
	body: unknown,
): string | undefined {
	const request = `${method.toUpperCase()} ${path}`;
	const envelope = ErrorEnvelopeSchema.safeParse(body);
	if (!envelope.success) {
		// Pages outside the API (such as the sign-in callback) are not JSON.
		if (!path.startsWith("/api/") && typeof body === "string") return undefined;
		return `${request} returned ${status} without an error body`;
	}
	const { code } = envelope.data.error;
	const codes = declared(method, path).get(status);
	if (codes?.has(code)) return undefined;
	return `${request} returned ${status} ${code}, which its route does not declare (declared for ${status}: ${codes === undefined ? "none" : [...codes].join(", ")})`;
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
