import {
	createConversation,
	createToolRegistry,
	defineTool,
	GenerationEventSchema,
	kagiSearchTool,
	optionsJsonSchema,
	PostMessagesResultSchema,
	putBlob,
	ToolInfoSchema,
	webFetchTool,
} from "@caw/core";
import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";
import {
	createTestContext,
	expectError,
	expectJson,
	parseSse,
	type TestContext,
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
			},
			{
				name: "kagi_search",
				description: kagiSearchTool.description,
				optionsSchema: optionsJsonSchema(kagiSearchTool),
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
			},
		]);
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

describe("generations with tools", () => {
	it("streams the steps and tool parts, and serves the result body", async () => {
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
			"step-start",
			"part",
			"usage",
			"part",
			"step-start",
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

		const step1 = await ctx.request(`/api/generations/${id}/steps/1/raw`);
		expect(step1.status).toBe(200);
		expect(
			(await ctx.request(`/api/generations/${id}/steps/2/raw`)).status,
		).toBe(404);
	});
});
