import type { ModelContext } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import {
	appendResponseChunks,
	getLastLlmCallContext,
	getLlmCallContext,
	getLlmCallRaw,
	getLlmCalls,
	getToolRuns,
	type LlmCall,
	type LlmCallRecord,
	saveAttempt,
	saveLlmCall,
	saveRequestBody,
	saveToolRun,
	stepTotals,
	sumUsage,
	type ToolRunRecord,
	withStepTotals,
} from "./generation-records.ts";
import { createGeneration } from "./generations.ts";
import {
	getLlmCallsWithContext,
	saveTestLlmCall,
	saveTestToolRuns,
} from "./test-helpers.ts";

let db: Db;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	conversationId = createConversation(db, { now: 1 }).id;
});

afterEach(() => {
	db.$client.close();
});

function create(): string {
	return createGeneration(db, {
		conversationId,
		purpose: "reply",
		settings: { provider: "p", model: "m" },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
	}).id;
}

function rowCounts() {
	return db.$client
		.prepare(
			`SELECT (SELECT count(*) FROM generation_llm_calls),
				(SELECT count(*) FROM generation_requests),
				(SELECT count(*) FROM generation_attempts),
				(SELECT count(*) FROM generation_response_chunks),
				(SELECT count(*) FROM generation_tool_runs)`,
		)
		.raw()
		.get();
}

const providerUsage = {
	prompt_tokens: 100,
	prompt_tokens_details: { cached_tokens: 40, ratio: 0.5 },
	service_tier: "日本",
	cost: null,
};

const context: ModelContext = {
	system: [{ source: "settings", text: "Be brief." }],
	tools: [
		{
			name: "web_fetch",
			description: "Fetches a page.",
			inputSchema: { type: "object", properties: { url: { type: "string" } } },
		},
	],
	toolChoice: "auto",
	messages: [{ role: "user", parts: [{ ref: { message: "m1", part: 0 } }] }],
};

const first: LlmCallRecord = {
	startedAt: 100,
	finishedAt: 120,
	finishReason: "tool-calls",
	usage: {
		inputTokens: 100,
		outputTokens: 20,
		totalTokens: 120,
		reasoningTokens: 0,
		cachedInputTokens: 40,
		cacheWriteInputTokens: 7,
	},
	providerUsage,
	outputStart: 0,
	outputEnd: 3,
	context,
	elidedToolResults: 0,
};

const second: LlmCallRecord = {
	startedAt: 141,
	outputStart: 5,
	elidedToolResults: 2,
	context: {
		...context,
		messages: [
			...context.messages,
			{
				role: "assistant",
				parts: [0, 1, 2, 3, 4].map((output) => ({ ref: { output } })),
			},
		],
	},
};

const attempts = [
	{ startedAt: 100, finishedAt: 105, status: 503, error: "HTTP 503" },
	{ startedAt: 110, finishedAt: 112, error: "network error" },
	{ startedAt: 115, finishedAt: 120, status: 200 },
];

const slowRun: ToolRunRecord = {
	call: 0,
	toolCallId: "call_2",
	toolName: "web_fetch",
	callPart: 2,
	resultPart: 4,
	startedAt: 121,
	finishedAt: 140,
	isError: true,
};

const runs: ToolRunRecord[] = [
	slowRun,
	{
		call: 0,
		toolCallId: "call_1",
		toolName: "web_fetch",
		callPart: 1,
		resultPart: 3,
		startedAt: 121,
		finishedAt: 130,
		isError: false,
	},
];

// Two LLM calls, the first with three attempts and two tool runs.
function saveExample(id: string): void {
	saveLlmCall(db, id, 0, first);
	attempts.forEach((attempt, i) => {
		saveAttempt(db, id, { call: 0, attempt: i }, attempt);
	});
	runs.forEach((run, seq) => {
		saveToolRun(db, id, seq, run);
	});
	saveLlmCall(db, id, 1, second);
	saveAttempt(db, id, { call: 1, attempt: 0 }, { startedAt: 142 });
}

describe("sumUsage", () => {
	it("sums the reported token counts, null without any", () => {
		expect(sumUsage([])).toBeNull();
		expect(sumUsage([undefined, {}])).toBeNull();
		expect(
			sumUsage([
				{ inputTokens: 1, outputTokens: 2 },
				undefined,
				{ inputTokens: 3, cacheWriteInputTokens: 4 },
			]),
		).toEqual({ inputTokens: 4, outputTokens: 2, cacheWriteInputTokens: 4 });
	});
});

describe("LLM calls", () => {
	it("are read back as saved, with their attempts and contexts", () => {
		const id = create();
		expect(getLlmCalls(db, id)).toEqual([]);
		saveExample(id);
		const expected: LlmCall[] = [
			{ ...first, call: 0, attempts },
			{ ...second, call: 1, attempts: [{ startedAt: 142 }] },
		];
		expect(getLlmCallsWithContext(db, id)).toEqual(expected);
		expect(JSON.parse(JSON.stringify(getLlmCallsWithContext(db, id)))).toEqual(
			JSON.parse(JSON.stringify(expected)),
		);
		expect(getLlmCalls(db, create())).toEqual([]);
	});

	it("keep the token counts in columns and the provider's usage apart", () => {
		const id = create();
		saveExample(id);
		expect(
			db.$client
				.prepare("SELECT * FROM generation_llm_calls ORDER BY call")
				.get(),
		).toEqual({
			generation_id: id,
			call: 0,
			started_at: 100,
			finished_at: 120,
			finish_reason: "tool-calls",
			input_tokens: 100,
			output_tokens: 20,
			total_tokens: 120,
			reasoning_tokens: 0,
			cached_input_tokens: 40,
			cache_write_input_tokens: 7,
			provider_usage: JSON.stringify(providerUsage),
			output_start: 0,
			output_end: 3,
			context: JSON.stringify(context),
			elided_tool_results: 0,
		});
	});

	it("are updated in place, keeping their attempts, raw data and tool runs", () => {
		const id = create();
		const other = create();
		saveExample(id);
		saveExample(other);
		saveRequestBody(db, id, { call: 1, requestBody: "{}" });
		appendResponseChunks(db, id, {
			call: 1,
			attempt: 0,
			seq: 0,
			chunks: [{ t: 0, data: "x" }],
		});
		const finished: LlmCallRecord = {
			...second,
			finishedAt: 160,
			finishReason: "stop",
			outputEnd: 6,
		};
		saveLlmCall(db, id, 1, finished);
		saveAttempt(
			db,
			id,
			{ call: 1, attempt: 0 },
			{ startedAt: 142, finishedAt: 159, status: 200 },
		);
		expect(getLlmCallsWithContext(db, id)[1]).toEqual({
			...finished,
			call: 1,
			attempts: [{ startedAt: 142, finishedAt: 159, status: 200 }],
		});
		expect(getLlmCallRaw(db, id, 1)).toEqual({
			requestBody: "{}",
			attempts: [{ startedAt: 142, responseChunks: [{ t: 0, data: "x" }] }],
		});
		expect(rowCounts()).toEqual([4, 1, 8, 1, 4]);
		expect(getLlmCallsWithContext(db, other)[1]).toEqual({
			...second,
			call: 1,
			attempts: [{ startedAt: 142 }],
		});
	});

	it("are listed without reading their contexts", () => {
		const id = create();
		saveExample(id);
		db.$client
			.prepare("UPDATE generation_llm_calls SET context = '{broken'")
			.run();
		const { context: _first, ...firstCall } = first;
		const { context: _second, ...secondCall } = second;
		expect(getLlmCalls(db, id)).toEqual([
			{ ...firstCall, call: 0, attempts },
			{ ...secondCall, call: 1, attempts: [{ startedAt: 142 }] },
		]);
		expect(() => getLlmCallContext(db, id, 0)).toThrow();
	});

	it("keep the order of more than ten calls and attempts", () => {
		const id = create();
		for (let call = 0; call < 12; call++) {
			saveLlmCall(db, id, call, { ...second, startedAt: call });
		}
		for (let attempt = 0; attempt < 12; attempt++) {
			saveAttempt(db, id, { call: 0, attempt }, { startedAt: attempt });
		}
		const calls = getLlmCalls(db, id);
		expect(calls.map((call) => call.startedAt)).toEqual(
			Array.from({ length: 12 }, (_, i) => i),
		);
		expect(calls[0]?.attempts.map((attempt) => attempt.startedAt)).toEqual(
			Array.from({ length: 12 }, (_, i) => i),
		);
	});

	it("reject invalid records and positions", () => {
		const id = create();
		saveExample(id);
		expect(() =>
			saveLlmCall(db, id, 0, {
				...first,
				// @ts-expect-error not a context
				context: { system: [] },
			}),
		).toThrow();
		for (const index of [-1, 0.5]) {
			expect(() => saveLlmCall(db, id, index, first)).toThrow();
			expect(() =>
				saveAttempt(db, id, { call: 0, attempt: index }, { startedAt: 1 }),
			).toThrow();
			expect(() => saveToolRun(db, id, index, slowRun)).toThrow();
		}
		expect(() =>
			saveLlmCall(db, id, 0, { ...first, outputStart: -1 }),
		).toThrow();
		expect(() => saveLlmCall(db, "missing", 0, first)).toThrow(/FOREIGN KEY/);
		expect(() =>
			saveAttempt(db, id, { call: 2, attempt: 0 }, { startedAt: 1 }),
		).toThrow(/FOREIGN KEY/);
		expect(getLlmCallsWithContext(db, id)).toEqual([
			{ ...first, call: 0, attempts },
			{ ...second, call: 1, attempts: [{ startedAt: 142 }] },
		]);
	});
});

describe("tool runs", () => {
	it("are read back in order, with or without an LLM call", () => {
		const id = create();
		saveLlmCall(db, id, 0, first);
		const prefetch: ToolRunRecord = {
			call: null,
			toolCallId: "app_1",
			toolName: "web_fetch",
			callPart: 0,
			startedAt: 90,
		};
		saveToolRun(db, id, 0, prefetch);
		runs.forEach((run, i) => {
			saveToolRun(db, id, i + 1, run);
		});
		expect(getToolRuns(db, id)).toEqual([
			{ ...prefetch, seq: 0 },
			...runs.map((run, i) => ({ ...run, seq: i + 1 })),
		]);
		saveToolRun(db, id, 0, {
			...prefetch,
			resultPart: 1,
			finishedAt: 99,
			isError: false,
		});
		expect(getToolRuns(db, id)[0]).toEqual({
			...prefetch,
			seq: 0,
			resultPart: 1,
			finishedAt: 99,
			isError: false,
		});
	});

	it("cannot refer to an LLM call without a row", () => {
		const id = create();
		expect(() => saveToolRun(db, id, 0, slowRun)).toThrow(/FOREIGN KEY/);
		expect(getToolRuns(db, id)).toEqual([]);
	});
});

describe("generation records", () => {
	it("are deleted with the generation", () => {
		const id = create();
		saveExample(id);
		saveRequestBody(db, id, { call: 0, requestBody: "{}" });
		appendResponseChunks(db, id, {
			call: 0,
			attempt: 2,
			seq: 0,
			chunks: [{ t: 0, data: "x" }],
		});
		saveToolRun(db, id, 2, {
			call: null,
			toolCallId: "app_1",
			toolName: "web_fetch",
			callPart: 0,
			startedAt: 1,
		});
		expect(rowCounts()).toEqual([2, 1, 4, 1, 3]);
		db.$client.prepare("DELETE FROM generations").run();
		expect(rowCounts()).toEqual([0, 0, 0, 0, 0]);
	});

	it("delete the raw data and tool runs of an LLM call with it", () => {
		const id = create();
		saveExample(id);
		saveRequestBody(db, id, { call: 0, requestBody: "{}" });
		appendResponseChunks(db, id, {
			call: 0,
			attempt: 2,
			seq: 0,
			chunks: [{ t: 0, data: "x" }],
		});
		db.$client.prepare("DELETE FROM generation_llm_calls WHERE call = 0").run();
		expect(rowCounts()).toEqual([1, 0, 1, 0, 0]);
	});
});

describe("raw data", () => {
	it("replaces the request body of a call", () => {
		const id = create();
		saveLlmCall(db, id, 0, first);
		expect(getLlmCallRaw(db, id, 0)).toEqual({
			requestBody: undefined,
			attempts: [],
		});
		for (const requestBody of ['{"a":1}', '{"a":2}']) {
			saveRequestBody(db, id, { call: 0, requestBody });
			expect(getLlmCallRaw(db, id, 0)?.requestBody).toBe(requestBody);
		}
		expect(rowCounts()).toEqual([1, 1, 0, 0, 0]);
	});

	it("joins the appended chunks of each attempt in the order of their positions", () => {
		const id = create();
		saveLlmCall(db, id, 0, first);
		saveAttempt(db, id, { call: 0, attempt: 0 }, { startedAt: 100 });
		saveAttempt(db, id, { call: 0, attempt: 1 }, { startedAt: 110 });
		const chunks = Array.from({ length: 12 }, (_, t) => ({ t, data: `${t}` }));
		// 10 sorts before 2 as text.
		for (const [start, end] of [
			[10, 12],
			[0, 2],
			[2, 10],
		] as const) {
			appendResponseChunks(db, id, {
				call: 0,
				attempt: 1,
				seq: start,
				chunks: chunks.slice(start, end),
			});
		}
		appendResponseChunks(db, id, {
			call: 0,
			attempt: 0,
			seq: 0,
			chunks: [{ t: 3, data: "busy" }],
		});
		expect(getLlmCallRaw(db, id, 0)).toEqual({
			requestBody: undefined,
			attempts: [
				{ startedAt: 100, responseChunks: [{ t: 3, data: "busy" }] },
				{ startedAt: 110, responseChunks: chunks },
			],
		});
		expect(getLlmCallRaw(db, id, 1)).toBeUndefined();
		expect(getLlmCallRaw(db, "missing", 0)).toBeUndefined();
	});

	it("adds no row for no chunks", () => {
		const id = create();
		appendResponseChunks(db, id, { call: 0, attempt: 0, seq: 0, chunks: [] });
		expect(rowCounts()).toEqual([0, 0, 0, 0, 0]);
	});

	it("does not overwrite stored chunks", () => {
		const id = create();
		saveLlmCall(db, id, 0, first);
		saveAttempt(db, id, { call: 0, attempt: 0 }, { startedAt: 100 });
		const append = (data: string) =>
			appendResponseChunks(db, id, {
				call: 0,
				attempt: 0,
				seq: 0,
				chunks: [{ t: 0, data }],
			});
		append("first");
		expect(() => append("second")).toThrow(/UNIQUE constraint failed/);
		expect(getLlmCallRaw(db, id, 0)?.attempts[0]?.responseChunks).toEqual([
			{ t: 0, data: "first" },
		]);
	});

	it("rejects invalid positions", () => {
		const id = create();
		const chunks = [{ t: 0, data: "" }];
		for (const invalid of [-1, 0.5]) {
			expect(() =>
				saveRequestBody(db, id, { call: invalid, requestBody: "" }),
			).toThrow();
			for (const position of [
				{ call: invalid, attempt: 0, seq: 0 },
				{ call: 0, attempt: invalid, seq: 0 },
				{ call: 0, attempt: 0, seq: invalid },
			]) {
				expect(() =>
					appendResponseChunks(db, id, { ...position, chunks }),
				).toThrow();
			}
		}
	});

	it("cannot be written for a call or attempt without a row", () => {
		const id = create();
		saveLlmCall(db, id, 0, first);
		expect(() => saveRequestBody(db, id, { call: 1, requestBody: "" })).toThrow(
			/FOREIGN KEY constraint failed/,
		);
		expect(() =>
			appendResponseChunks(db, id, {
				call: 0,
				attempt: 0,
				seq: 0,
				chunks: [{ t: 0, data: "" }],
			}),
		).toThrow(/FOREIGN KEY constraint failed/);
		expect(rowCounts()).toEqual([1, 0, 0, 0, 0]);
	});
});

describe("getLlmCallContext", () => {
	it("gives the context the call was saved with", () => {
		const id = create();
		expect(getLlmCallContext(db, id, 0)).toBeUndefined();
		saveTestLlmCall(db, id, 0, { startedAt: 1, context });
		expect(getLlmCallContext(db, id, 0)).toEqual(context);
		expect(getLlmCallContext(db, id, 1)).toBeUndefined();
		expect(getLlmCallContext(db, "missing", 0)).toBeUndefined();
	});
});

describe("getLastLlmCallContext", () => {
	it("gives the context of the call with the highest number", () => {
		const id = create();
		expect(getLastLlmCallContext(db, id)).toBeUndefined();
		saveLlmCall(db, id, 1, second);
		saveLlmCall(db, id, 0, first);
		saveLlmCall(db, create(), 2, first);
		expect(getLastLlmCallContext(db, id)).toEqual(second.context);
	});
});

describe("withStepTotals", () => {
	function save(
		id: string,
		calls: readonly (Pick<
			LlmCallRecord,
			"usage" | "finishReason" | "providerUsage"
		> &
			Partial<Pick<LlmCallRecord, "elidedToolResults">>)[],
	): void {
		calls.forEach((record, index) => {
			saveTestLlmCall(db, id, index, { startedAt: 1, ...record });
		});
	}

	function call(
		usage: LlmCallRecord["usage"],
		finishReason?: string,
		providerUsage?: LlmCallRecord["providerUsage"],
	) {
		return { usage, finishReason, providerUsage };
	}

	it("adds the summed usage, and the finish reason and the elided results of the last call", () => {
		const none = create();
		const running = create();
		const finished = create();
		const unreported = create();
		save(running, [first, second]);
		save(finished, [
			first,
			{
				...second,
				usage: { inputTokens: 5, outputTokens: 6 },
				finishReason: "stop",
			},
		]);
		save(unreported, [call(undefined, "stop")]);
		const usage = first.usage;
		expect(
			withStepTotals(
				db,
				[finished, none, running, unreported].map((id) => ({ id })),
			),
		).toEqual([
			{
				id: finished,
				usage: { ...usage, inputTokens: 105, outputTokens: 26 },
				finishReason: "stop",
				elidedToolResults: 2,
			},
			{ id: none, usage: null, finishReason: null, elidedToolResults: 0 },
			{ id: running, usage, finishReason: null, elidedToolResults: 2 },
			{
				id: unreported,
				usage: null,
				finishReason: "stop",
				elidedToolResults: 0,
			},
		]);
		expect(withStepTotals(db, [])).toEqual([]);
		expect(stepTotals(getLlmCalls(db, running))).toEqual({
			usage,
			finishReason: null,
			elidedToolResults: 2,
		});
	});

	it("gives no finish reason for a generation that ended with its prefetch", () => {
		const id = create();
		saveTestToolRuns(db, id, [
			{
				call: null,
				toolCallId: "app_1",
				toolName: "web_fetch",
				startedAt: 1,
				finishedAt: 2,
			},
		]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{ id, usage: null, finishReason: null, elidedToolResults: 0 },
		]);
		expect(stepTotals(getLlmCalls(db, id))).toEqual({
			usage: null,
			finishReason: null,
			elidedToolResults: 0,
		});
	});

	it("gives no usage nor finish reason for a generation without LLM calls", () => {
		const id = create();
		expect(withStepTotals(db, [{ id, extra: 1 }])).toEqual([
			{ id, extra: 1, usage: null, finishReason: null, elidedToolResults: 0 },
		]);
	});

	it("sums each token count over the calls that reported it", () => {
		const id = create();
		save(id, [
			call({ inputTokens: 10, outputTokens: 1 }, "tool-calls"),
			call(undefined, "tool-calls"),
			call({ inputTokens: 20, reasoningTokens: 0 }, "stop", { a: 1 }),
		]);
		const [totals] = withStepTotals(db, [{ id }]);
		expect(totals).toEqual({
			id,
			usage: { inputTokens: 30, outputTokens: 1, reasoningTokens: 0 },
			finishReason: "stop",
			elidedToolResults: 0,
		});
		expect(Object.keys(totals?.usage ?? {}).sort()).toEqual([
			"inputTokens",
			"outputTokens",
			"reasoningTokens",
		]);
	});

	it("gives no usage when the calls have only the provider's usage", () => {
		const id = create();
		save(id, [
			call(undefined, undefined, providerUsage),
			call(undefined, "length", { a: 1 }),
		]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{ id, usage: null, finishReason: "length", elidedToolResults: 0 },
		]);
	});

	it("takes the finish reason of the last call even when it has none", () => {
		const id = create();
		save(id, [call({ outputTokens: 3 }, "tool-calls"), call(undefined)]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{
				id,
				usage: { outputTokens: 3 },
				finishReason: null,
				elidedToolResults: 0,
			},
		]);
	});

	it("totals several generations apart, in the order given", () => {
		const a = create();
		const b = create();
		const c = create();
		save(a, [call({ inputTokens: 1 }, "stop")]);
		save(b, [call({ inputTokens: 2 }), call({ outputTokens: 5 }, "length")]);
		save(
			c,
			Array.from({ length: 12 }, (_, i) => call({ totalTokens: i }, `r${i}`)),
		);
		expect(
			withStepTotals(
				db,
				[c, create(), a, b].map((id) => ({ id })),
			),
		).toEqual([
			{
				id: c,
				usage: { totalTokens: 66 },
				finishReason: "r11",
				elidedToolResults: 0,
			},
			expect.objectContaining({
				usage: null,
				finishReason: null,
				elidedToolResults: 0,
			}),
			{
				id: a,
				usage: { inputTokens: 1 },
				finishReason: "stop",
				elidedToolResults: 0,
			},
			{
				id: b,
				usage: { inputTokens: 2, outputTokens: 5 },
				finishReason: "length",
				elidedToolResults: 0,
			},
		]);
	});

	it("takes the number of elided results of the last call even when it is lower", () => {
		const id = create();
		save(id, [
			{ ...call(undefined, "tool-calls"), elidedToolResults: 3 },
			{ ...call(undefined, "tool-calls"), elidedToolResults: 5 },
			call(undefined, "stop"),
		]);
		expect(withStepTotals(db, [{ id }])).toMatchObject([
			{ elidedToolResults: 0 },
		]);
	});

	it("reads the number of elided results from its index", () => {
		const plan = z
			.array(z.object({ detail: z.string() }))
			.parse(
				db.$client
					.prepare(
						"EXPLAIN QUERY PLAN SELECT elided_tool_results FROM generation_llm_calls WHERE generation_id = 'g' ORDER BY call DESC LIMIT 1",
					)
					.all(),
			);
		expect(plan.map(({ detail }) => detail).join()).toContain(
			"COVERING INDEX generation_llm_calls_elided_tool_results_idx",
		);
	});

	it("agrees with stepTotals over the saved calls", () => {
		const cases = [
			[],
			[first, second],
			[call(undefined, undefined, providerUsage)],
			[call(undefined, "stop")],
			[
				call({ inputTokens: 10, cachedInputTokens: 4 }, "tool-calls"),
				call(undefined, "tool-calls", { a: 1 }),
				call(
					{
						inputTokens: 12,
						outputTokens: 3,
						totalTokens: 15,
						reasoningTokens: 2,
						cacheWriteInputTokens: 1,
					},
					"stop",
				),
			],
			[call({ outputTokens: 0 }), call({ outputTokens: 0 }, "error")],
		];
		const ids = cases.map((records) => {
			const id = create();
			save(id, records);
			return id;
		});
		expect(
			withStepTotals(
				db,
				ids.map((id) => ({ id })),
			),
		).toEqual(ids.map((id) => ({ id, ...stepTotals(getLlmCalls(db, id)) })));
	});
});
