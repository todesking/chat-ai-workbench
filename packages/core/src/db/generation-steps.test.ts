import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GenerationStep } from "../shared/generation.ts";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import {
	getGenerationStepKind,
	getGenerationSteps,
	saveGenerationStep,
	stepTotals,
	sumUsage,
	withStepTotals,
} from "./generation-steps.ts";
import { createGeneration } from "./generations.ts";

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

function save(id: string, steps: readonly GenerationStep[]): void {
	steps.forEach((step, index) => {
		saveGenerationStep(db, id, index, step);
	});
}

function rowCounts() {
	return db.$client
		.prepare(
			"SELECT (SELECT count(*) FROM generation_steps), (SELECT count(*) FROM generation_attempts), (SELECT count(*) FROM generation_tool_runs)",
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

const steps: GenerationStep[] = [
	{
		kind: "llm",
		startedAt: 100,
		finishedAt: 150,
		attempts: [
			{ startedAt: 100, finishedAt: 105, status: 503, error: "HTTP 503" },
			{ startedAt: 110, finishedAt: 112, error: "network error" },
			{ startedAt: 115, finishedAt: 120, status: 200 },
		],
		usage: {
			inputTokens: 100,
			outputTokens: 20,
			totalTokens: 120,
			reasoningTokens: 0,
			cachedInputTokens: 40,
			cacheWriteInputTokens: 7,
		},
		providerUsage,
		finishReason: "tool-calls",
		toolRuns: [
			{
				toolCallId: "call_2",
				toolName: "web_fetch",
				startedAt: 121,
				finishedAt: 140,
				isError: true,
			},
			{
				toolCallId: "call_1",
				toolName: "web_fetch",
				startedAt: 121,
				finishedAt: 130,
				isError: false,
			},
		],
	},
	{ kind: "llm", startedAt: 151, attempts: [{ startedAt: 152 }], toolRuns: [] },
];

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

describe("generation steps", () => {
	it("are read back as saved", () => {
		const id = create();
		expect(getGenerationSteps(db, id)).toEqual([]);
		save(id, steps);
		expect(getGenerationSteps(db, id)).toEqual(steps);
		expect(JSON.parse(JSON.stringify(getGenerationSteps(db, id)))).toEqual(
			JSON.parse(JSON.stringify(steps)),
		);
		expect(getGenerationSteps(db, create())).toEqual([]);
	});

	it("read the provider's usage back as providerUsage, apart from the token counts", () => {
		const id = create();
		const step: GenerationStep = {
			kind: "llm",
			startedAt: 1,
			attempts: [],
			usage: { inputTokens: 3 },
			providerUsage: [1, "a", { b: null }],
			toolRuns: [],
		};
		save(id, [step, { ...step, usage: undefined, providerUsage: { a: 1 } }]);
		const [first, second] = getGenerationSteps(db, id);
		expect(first?.providerUsage).toEqual([1, "a", { b: null }]);
		expect(first?.usage).toEqual({ inputTokens: 3 });
		expect(first?.usage).not.toHaveProperty("raw");
		expect(second?.providerUsage).toEqual({ a: 1 });
		expect(second?.usage).toBeUndefined();
		expect(getGenerationSteps(db, id)[0]).toEqual(step);
	});

	it("keep the token counts in columns and the provider's usage apart", () => {
		const id = create();
		save(id, steps);
		expect(
			db.$client.prepare("SELECT * FROM generation_steps ORDER BY step").get(),
		).toEqual({
			generation_id: id,
			step: 0,
			kind: "llm",
			started_at: 100,
			finished_at: 150,
			finish_reason: "tool-calls",
			input_tokens: 100,
			output_tokens: 20,
			total_tokens: 120,
			reasoning_tokens: 0,
			cached_input_tokens: 40,
			cache_write_input_tokens: 7,
			provider_usage: JSON.stringify(providerUsage),
		});
	});

	it("are replaced one at a time", () => {
		const id = create();
		const other = create();
		save(id, steps);
		save(other, steps);
		const updated: GenerationStep = {
			kind: "llm",
			startedAt: 151,
			finishedAt: 160,
			attempts: [{ startedAt: 152, finishedAt: 159, status: 200 }],
			finishReason: "stop",
			toolRuns: [],
		};
		saveGenerationStep(db, id, 1, updated);
		expect(getGenerationSteps(db, id)).toEqual([steps[0], updated]);
		saveGenerationStep(db, id, 0, {
			kind: "llm",
			startedAt: 1,
			attempts: [],
			toolRuns: [],
		});
		expect(getGenerationSteps(db, id)).toEqual([
			{ kind: "llm", startedAt: 1, attempts: [], toolRuns: [] },
			updated,
		]);
		expect(getGenerationSteps(db, other)).toEqual(steps);
	});

	it("keep the kind of each step", () => {
		const id = create();
		const prefetch: GenerationStep = {
			kind: "prefetch",
			startedAt: 90,
			finishedAt: 99,
			attempts: [],
			toolRuns: [
				{
					toolCallId: "app_1",
					toolName: "web_fetch",
					startedAt: 91,
					finishedAt: 98,
					isError: false,
				},
			],
		};
		save(id, [prefetch, ...steps]);
		expect(getGenerationSteps(db, id)).toEqual([prefetch, ...steps]);
		expect(getGenerationStepKind(db, id, 0)).toBe("prefetch");
		expect(getGenerationStepKind(db, id, 1)).toBe("llm");
		expect(getGenerationStepKind(db, id, 3)).toBeUndefined();
		expect(getGenerationStepKind(db, "missing", 0)).toBeUndefined();
	});

	it("keep the order of more than ten attempts and tool runs", () => {
		const id = create();
		const step: GenerationStep = {
			kind: "llm",
			startedAt: 0,
			attempts: Array.from({ length: 12 }, (_, i) => ({ startedAt: i })),
			toolRuns: Array.from({ length: 12 }, (_, i) => ({
				toolCallId: `call_${i}`,
				toolName: "t",
				startedAt: i,
			})),
		};
		save(id, [step]);
		expect(getGenerationSteps(db, id)).toEqual([step]);
	});

	it("reject invalid records and positions", () => {
		const id = create();
		save(id, steps);
		expect(() =>
			// @ts-expect-error missing toolRuns
			saveGenerationStep(db, id, 0, { startedAt: 1, attempts: [] }),
		).toThrow();
		for (const index of [-1, 0.5]) {
			expect(() =>
				saveGenerationStep(db, id, index, {
					kind: "llm",
					startedAt: 1,
					attempts: [],
					toolRuns: [],
				}),
			).toThrow();
		}
		expect(() =>
			saveGenerationStep(db, "missing", 0, {
				kind: "llm",
				startedAt: 1,
				attempts: [],
				toolRuns: [],
			}),
		).toThrow(/FOREIGN KEY/);
		expect(getGenerationSteps(db, id)).toEqual(steps);
	});

	it("are deleted with the generation", () => {
		save(create(), steps);
		expect(rowCounts()).toEqual([2, 4, 2]);
		db.$client.prepare("DELETE FROM generations").run();
		expect(rowCounts()).toEqual([0, 0, 0]);
	});
});

describe("withStepTotals", () => {
	it("adds the summed usage and the last step's finish reason", () => {
		const none = create();
		const running = create();
		const finished = create();
		const unreported = create();
		save(running, steps);
		save(
			finished,
			steps.map((step, i) =>
				i === 0
					? step
					: {
							...step,
							usage: { inputTokens: 5, outputTokens: 6 },
							finishReason: "stop",
						},
			),
		);
		save(unreported, [
			{
				kind: "llm",
				startedAt: 1,
				attempts: [],
				finishReason: "stop",
				toolRuns: [],
			},
		]);
		const first = {
			inputTokens: 100,
			outputTokens: 20,
			totalTokens: 120,
			reasoningTokens: 0,
			cachedInputTokens: 40,
			cacheWriteInputTokens: 7,
		};
		expect(
			withStepTotals(
				db,
				[finished, none, running, unreported].map((id) => ({ id })),
			),
		).toEqual([
			{
				id: finished,
				usage: { ...first, inputTokens: 105, outputTokens: 26 },
				finishReason: "stop",
			},
			{ id: none, usage: null, finishReason: null },
			{ id: running, usage: first, finishReason: null },
			{ id: unreported, usage: null, finishReason: "stop" },
		]);
		expect(withStepTotals(db, [])).toEqual([]);
		expect(stepTotals(getGenerationSteps(db, running))).toEqual({
			usage: first,
			finishReason: null,
		});
	});

	function step(
		usage: GenerationStep["usage"],
		finishReason?: string,
		providerUsage?: GenerationStep["providerUsage"],
	): GenerationStep {
		return {
			kind: "llm",
			startedAt: 1,
			attempts: [],
			usage,
			providerUsage,
			finishReason,
			toolRuns: [],
		};
	}

	it("gives no finish reason for a generation that ended with its prefetch step", () => {
		const id = create();
		const prefetch: GenerationStep = {
			kind: "prefetch",
			startedAt: 1,
			finishedAt: 2,
			attempts: [],
			toolRuns: [],
		};
		save(id, [prefetch]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{ id, usage: null, finishReason: null },
		]);
		expect(stepTotals(getGenerationSteps(db, id))).toEqual({
			usage: null,
			finishReason: null,
		});
	});

	it("gives no usage nor finish reason for a generation without steps", () => {
		const id = create();
		expect(withStepTotals(db, [{ id, extra: 1 }])).toEqual([
			{ id, extra: 1, usage: null, finishReason: null },
		]);
	});

	it("sums each token count over the steps that reported it", () => {
		const id = create();
		save(id, [
			step({ inputTokens: 10, outputTokens: 1 }, "tool-calls"),
			step(undefined, "tool-calls"),
			step({ inputTokens: 20, reasoningTokens: 0 }, "stop", { a: 1 }),
		]);
		const [totals] = withStepTotals(db, [{ id }]);
		expect(totals).toEqual({
			id,
			usage: { inputTokens: 30, outputTokens: 1, reasoningTokens: 0 },
			finishReason: "stop",
		});
		expect(Object.keys(totals?.usage ?? {}).sort()).toEqual([
			"inputTokens",
			"outputTokens",
			"reasoningTokens",
		]);
	});

	it("gives no usage when the steps have only the provider's usage", () => {
		const id = create();
		save(id, [
			step(undefined, undefined, providerUsage),
			step(undefined, "length", { a: 1 }),
		]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{ id, usage: null, finishReason: "length" },
		]);
	});

	it("takes the finish reason of the last step even when it has none", () => {
		const id = create();
		save(id, [step({ outputTokens: 3 }, "tool-calls"), step(undefined)]);
		expect(withStepTotals(db, [{ id }])).toEqual([
			{ id, usage: { outputTokens: 3 }, finishReason: null },
		]);
	});

	it("totals several generations apart, in the order given", () => {
		const a = create();
		const b = create();
		const c = create();
		save(a, [step({ inputTokens: 1 }, "stop")]);
		save(b, [step({ inputTokens: 2 }), step({ outputTokens: 5 }, "length")]);
		save(
			c,
			Array.from({ length: 12 }, (_, i) => step({ totalTokens: i }, `r${i}`)),
		);
		expect(
			withStepTotals(
				db,
				[c, create(), a, b].map((id) => ({ id })),
			),
		).toEqual([
			{ id: c, usage: { totalTokens: 66 }, finishReason: "r11" },
			expect.objectContaining({ usage: null, finishReason: null }),
			{ id: a, usage: { inputTokens: 1 }, finishReason: "stop" },
			{
				id: b,
				usage: { inputTokens: 2, outputTokens: 5 },
				finishReason: "length",
			},
		]);
	});

	it("agrees with stepTotals over the saved steps", () => {
		const cases: GenerationStep[][] = [
			[],
			steps,
			[step(undefined, undefined, providerUsage)],
			[step(undefined, "stop")],
			[
				step({ inputTokens: 10, cachedInputTokens: 4 }, "tool-calls"),
				step(undefined, "tool-calls", { a: 1 }),
				step(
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
			[step({ outputTokens: 0 }), step({ outputTokens: 0 }, "error")],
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
		).toEqual(
			ids.map((id) => ({ id, ...stepTotals(getGenerationSteps(db, id)) })),
		);
	});
});
