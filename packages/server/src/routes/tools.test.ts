import { createConversation } from "@caw/core";
import {
	createToolRegistry,
	defineTool,
	kagiSearchTool,
	loadTokenCounter,
	optionsJsonSchema,
	putBlob,
	webFetchTool,
	webSearchTool,
} from "@caw/core/testing";
import {
	ConversationDetailSchema,
	GenerationEventSchema,
	GenerationSchema,
	PostMessagesResultSchema,
	ToolInfoSchema,
} from "@caw/shared";
import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";
import {
	createTestContext,
	expectError,
	expectJson,
	followEvents,
	parseSse,
	type TestContext,
	testConfig,
} from "../test-helpers.ts";

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({}),
	async execute(input, _options, ctx) {
		const blobHash = await ctx.saveBlob(
			new TextEncoder().encode(`Body of ${input.text}`),
			"text/markdown",
		);
		return {
			output: { echo: input.text },
			body: { blobHash, mediaType: "text/markdown" },
		};
	},
});

let t: TestContext | undefined;

afterEach(async () => {
	await t?.close();
	t = undefined;
});

describe("GET /api/tools", () => {
	it("lists the built-in tools", async () => {
		t = createTestContext();
		const tools = await expectJson(
			t.request("/api/tools"),
			200,
			ToolInfoSchema.array(),
		);
		expect(tools).toEqual([
			{
				name: "web_fetch",
				description: webFetchTool.description,
				optionsSchema: optionsJsonSchema(webFetchTool),
				defaults: {},
			},
			{
				name: "kagi_search",
				description: kagiSearchTool.description,
				optionsSchema: optionsJsonSchema(kagiSearchTool),
				defaults: {},
			},
			{
				name: "web_search",
				description: webSearchTool.description,
				optionsSchema: optionsJsonSchema(webSearchTool),
				defaults: {},
				providerTypes: ["openai", "chatgpt"],
			},
		]);
		expect(tools[0]?.optionsSchema).toMatchObject({
			type: "object",
			properties: { maxChars: { type: "integer", default: 100_000 } },
		});
	});

	it("lists the runner's tools", async () => {
		t = createTestContext({ tools: createToolRegistry([echoTool]) });
		expect(
			await expectJson(t.request("/api/tools"), 200, ToolInfoSchema.array()),
		).toEqual([
			{
				name: "echo",
				description: "Echoes the text.",
				optionsSchema: {
					type: "object",
					properties: {},
					additionalProperties: false,
				},
				defaults: {},
			},
		]);
	});

	it("gives the defaults of config.json", async () => {
		t = createTestContext({
			config: {
				...testConfig(),
				tools: {
					web_fetch: { options: { maxChars: 1000 } },
					kagi_search: { apiKey: { env: "KAGI_API_KEY" } },
					unknown: { options: { x: 1 } },
				},
			},
		});
		const tools = await expectJson(
			t.request("/api/tools"),
			200,
			ToolInfoSchema.array(),
		);
		expect(tools.map(({ name, defaults }) => ({ name, defaults }))).toEqual([
			{ name: "web_fetch", defaults: { maxChars: 1000 } },
			{ name: "kagi_search", defaults: {} },
			{ name: "web_search", defaults: {} },
		]);
	});
});

describe("PUT /api/tools/{name}/options", () => {
	it("replaces the defaults in config.json with the options as sent", async () => {
		const ctx = createTestContext({
			config: {
				...testConfig(),
				tools: {
					kagi_search: {
						apiKey: { env: "KAGI_API_KEY" },
						options: { limit: 3 },
					},
				},
			},
		});
		t = ctx;
		const events = await followEvents(ctx);
		const tool = await expectJson(
			ctx.json("PUT", "/api/tools/kagi_search/options", { region: "jp" }),
			200,
			ToolInfoSchema,
		);
		expect(tool).toEqual({
			name: "kagi_search",
			description: kagiSearchTool.description,
			optionsSchema: optionsJsonSchema(kagiSearchTool),
			defaults: { region: "jp" },
		});
		expect(ctx.store.getConfig().tools).toEqual({
			kagi_search: {
				apiKey: { env: "KAGI_API_KEY" },
				options: { region: "jp" },
			},
		});
		expect(await events.received()).toEqual([{ type: "config" }]);
		const listed = await expectJson(
			ctx.request("/api/tools"),
			200,
			ToolInfoSchema.array(),
		);
		expect(
			listed.find((item) => item.name === "kagi_search")?.defaults,
		).toEqual({ region: "jp" });
		await events.close();
	});

	it("removes the defaults when given an empty object", async () => {
		const ctx = createTestContext({
			config: {
				...testConfig(),
				tools: {
					web_fetch: { options: { maxChars: 1000 } },
					kagi_search: {
						apiKey: { env: "KAGI_API_KEY" },
						options: { limit: 3 },
					},
				},
			},
		});
		t = ctx;
		for (const name of ["web_fetch", "kagi_search"]) {
			const tool = await expectJson(
				ctx.json("PUT", `/api/tools/${name}/options`, {}),
				200,
				ToolInfoSchema,
			);
			expect(tool.defaults).toEqual({});
		}
		expect(ctx.store.getConfig().tools).toEqual({
			kagi_search: { apiKey: { env: "KAGI_API_KEY" } },
		});
	});

	it("rejects options that do not match the tool's schema", async () => {
		const ctx = createTestContext();
		t = ctx;
		const error = await expectError(
			ctx.json("PUT", "/api/tools/web_fetch/options", { maxChars: 0 }),
			400,
			"invalid_settings",
		);
		expect(error.details?.issues).toEqual([
			{ path: ["maxChars"], message: expect.any(String) },
		]);
		expect(ctx.store.getConfig().tools).toBeUndefined();
	});

	it("returns 404 for unknown tools", async () => {
		const ctx = createTestContext();
		t = ctx;
		await expectError(
			ctx.json("PUT", "/api/tools/missing/options", {}),
			404,
			"not_found",
		);
		expect(ctx.store.getConfig().tools).toBeUndefined();
	});

	it("rejects bodies that are not objects", async () => {
		const ctx = createTestContext();
		t = ctx;
		await expectError(
			ctx.json("PUT", "/api/tools/web_fetch/options", [1]),
			400,
			"validation_error",
		);
	});
});

describe("GET /api/blobs/:hash", () => {
	it("returns the blob with its media type", async () => {
		t = createTestContext();
		const hash = putBlob(t.db, {
			data: new TextEncoder().encode("<p>page</p>"),
			mediaType: "text/html; charset=utf-8",
		});
		const res = await t.request(`/api/blobs/${hash}`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(res.headers.get("content-security-policy")).toBe("sandbox");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await res.text()).toBe("<p>page</p>");
	});

	it("returns binary data unchanged", async () => {
		t = createTestContext();
		const data = new Uint8Array([0, 255, 1, 128]);
		const hash = putBlob(t.db, { data, mediaType: "image/png" });
		const res = await t.request(`/api/blobs/${hash}`);
		expect(res.headers.get("content-type")).toBe("image/png");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(data);
	});

	it("returns 404 for unknown blobs and 400 for malformed hashes", async () => {
		t = createTestContext();
		await expectError(
			t.request(`/api/blobs/${"a".repeat(64)}`),
			404,
			"not_found",
		);
		for (const hash of ["abc", "A".repeat(64), `${"g".repeat(64)}`]) {
			await expectError(
				t.request(`/api/blobs/${hash}`),
				400,
				"validation_error",
			);
		}
	});
});

const LONG = "word ".repeat(100);

describe("generations with tools", () => {
	it("streams the LLM calls and tool parts, and serves the result body", async () => {
		const ctx = createTestContext({ tools: createToolRegistry([echoTool]) });
		t = ctx;
		const conversationId = createConversation(ctx.db, { title: "Chat" }).id;
		const result = await expectJson(
			ctx.json("POST", `/api/conversations/${conversationId}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Q" }] },
				generate: { patch: { tools: { echo: {} } } },
			}),
			201,
			PostMessagesResultSchema,
		);
		const id = result.generation?.id ?? "";
		const first = await ctx.nextStream();
		first.toolCall("call_1", "echo", { text: "hi" });
		first.finish("tool-calls");
		const second = await ctx.nextStream();
		second.text("Done");
		second.finish();
		await ctx.runner.idle();

		const res = await ctx.request(`/api/generations/${id}/events`);
		const events = parseSse(await res.text());
		for (const event of events) {
			expect(
				GenerationEventSchema.safeParse(JSON.parse(event.data)).error,
			).toBeUndefined();
		}
		expect(events.map((e) => e.event)).toEqual([
			"started",
			"llm-call-start",
			"part",
			"usage",
			"part",
			"llm-call-start",
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		const resultEvent = JSON.parse(events[4]?.data ?? "null");
		expect(resultEvent).toMatchObject({
			type: "part",
			index: 1,
			part: { type: "tool-result", toolCallId: "call_1", isError: false },
		});
		const body = await ctx.request(
			`/api/blobs/${resultEvent.part.body.blobHash}`,
		);
		expect(body.headers.get("content-type")).toBe("text/markdown");
		expect(await body.text()).toBe("Body of hi");

		const generation = await expectJson(
			ctx.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
		expect(generation.toolOptions).toEqual({ echo: {} });

		expect(generation.toolRuns).toEqual([
			expect.objectContaining({
				call: 0,
				toolCallId: "call_1",
				callPart: 0,
				resultPart: 1,
			}),
		]);
		const call1 = await ctx.request(`/api/generations/${id}/calls/1/raw`);
		expect(call1.status).toBe(200);
		expect(
			(await ctx.request(`/api/generations/${id}/calls/2/raw`)).status,
		).toBe(404);
	});
});

describe("GET /api/generations/{id} toolOptions", () => {
	async function generate(ctx: TestContext, patch: object) {
		const conversationId = createConversation(ctx.db, { title: "Chat" }).id;
		const result = await expectJson(
			ctx.json("POST", `/api/conversations/${conversationId}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Q" }] },
				generate: { patch },
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await ctx.nextStream();
		stream.text("A");
		stream.finish();
		await ctx.runner.idle();
		return expectJson(
			ctx.request(`/api/generations/${result.generation?.id ?? ""}`),
			200,
			GenerationSchema,
		);
	}

	it("gives the options the tools ran with", async () => {
		const ctx = createTestContext({
			config: {
				...testConfig(),
				tools: { web_fetch: { options: { maxChars: 1000 } } },
			},
		});
		t = ctx;
		const generation = await generate(ctx, {
			tools: { web_fetch: { cacheMaxAge: 0 } },
		});
		expect(generation.settings.tools).toEqual({
			web_fetch: { cacheMaxAge: 0 },
		});
		expect(generation.toolOptions).toEqual({
			web_fetch: { maxChars: 1000, cacheMaxAge: 0, kagiExtractFallback: false },
		});
	});

	it("is null without tools", async () => {
		t = createTestContext();
		expect((await generate(t, {})).toolOptions).toBeNull();
	});

	it("tell how many old results a reply was written without", async () => {
		await loadTokenCounter();
		const ctx = createTestContext({ tools: createToolRegistry([echoTool]) });
		t = ctx;
		const conversationId = createConversation(ctx.db, { title: "Chat" }).id;
		const result = await expectJson(
			ctx.json("POST", `/api/conversations/${conversationId}/messages`, {
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Q" }] },
				generate: {
					patch: { tools: { echo: {} }, elideToolResultsThreshold: 200 },
				},
			}),
			201,
			PostMessagesResultSchema,
		);
		expect(result.messages[1]?.generation?.elidedToolResults).toBe(0);
		for (const id of ["call_1", "call_2"]) {
			const stream = await ctx.nextStream();
			stream.toolCall(id, "echo", { text: id === "call_1" ? LONG : "b" });
			stream.finish("tool-calls");
		}
		const last = await ctx.nextStream();
		last.text("Done");
		last.finish();
		await ctx.runner.idle();

		const conversation = await expectJson(
			ctx.request(`/api/conversations/${conversationId}`),
			200,
			ConversationDetailSchema,
		);
		expect(
			conversation.messages.map(
				({ generation }) => generation?.elidedToolResults,
			),
		).toEqual([undefined, 1]);
		const events = await ctx.request(
			`/api/generations/${result.generation?.id}/events`,
		);
		expect(
			parseSse(await events.text())
				.filter(({ event }) => event === "llm-call-start")
				.map(({ data }) => JSON.parse(data)),
		).toEqual([
			expect.objectContaining({ call: 0, elidedToolResults: 0 }),
			expect.objectContaining({ call: 1, elidedToolResults: 0 }),
			expect.objectContaining({ call: 2, elidedToolResults: 1 }),
		]);
	});
});
