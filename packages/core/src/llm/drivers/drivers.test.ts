import {
	type JsonObject,
	type JsonValue,
	ProviderTypeSchema,
	type ReasoningLevel,
} from "@caw/shared";
import { describe, expect, it } from "vitest";
import { type ProviderCall, providerDriver } from "./index.ts";

const call: ProviderCall = {
	params: {
		temperature: 0.5,
		topP: 0.9,
		maxOutputTokens: 100,
		reasoning: "high",
	},
	providerOptions: {
		openai: { include: ["file_search_call.results"], store: true },
		anthropic: { sendReasoning: true },
	},
};

describe("prepareCall", () => {
	it.each(ProviderTypeSchema.options.filter((type) => type !== "chatgpt"))(
		"passes the settings of %s providers through",
		(type) => {
			expect(
				providerDriver(type).prepareCall(structuredClone(call), { model: "m" }),
			).toEqual(call);
		},
	);

	it("turns store off for openai unless it is set", () => {
		const prepare = (providerOptions: ProviderCall["providerOptions"]) =>
			providerDriver("openai").prepareCall(
				{ params: { temperature: 1 }, providerOptions },
				{ model: "m" },
			);
		expect(prepare(undefined)).toEqual({
			params: { temperature: 1 },
			providerOptions: { openai: { store: false } },
		});
		expect(
			prepare({
				openai: { textVerbosity: "low" },
				anthropic: { sendReasoning: true },
			}).providerOptions,
		).toEqual({
			openai: { textVerbosity: "low", store: false },
			anthropic: { sendReasoning: true },
		});
		expect(prepare({ openai: { store: null } }).providerOptions).toEqual({
			openai: { store: false },
		});
		for (const store of [true, false]) {
			expect(prepare({ openai: { store } }).providerOptions).toEqual({
				openai: { store },
			});
		}
	});

	it("sends chatgpt calls with store: false and encrypted reasoning", () => {
		expect(
			providerDriver("chatgpt").prepareCall(structuredClone(call), {
				model: "m",
			}),
		).toEqual({
			params: { reasoning: "high" },
			providerOptions: {
				openai: {
					include: ["file_search_call.results", "reasoning.encrypted_content"],
					store: false,
				},
				anthropic: { sendReasoning: true },
			},
		});
	});

	it("adds the chatgpt settings when none are set", () => {
		expect(
			providerDriver("chatgpt").prepareCall(
				{
					params: undefined,
					providerOptions: undefined,
				},
				{ model: "m" },
			),
		).toEqual({
			params: {},
			providerOptions: {
				openai: { store: false, include: ["reasoning.encrypted_content"] },
			},
		});
	});

	it("sends only the reasoning of the params for chatgpt, and any options", () => {
		const openai = {
			textVerbosity: "high",
			reasoningSummary: "concise",
			reasoningContext: "current_turn",
			serviceTier: "priority",
			unknownOption: { nested: [1, null] },
		};
		const prepared = providerDriver("chatgpt").prepareCall(
			{
				params: {
					temperature: 0.5,
					topP: 0.9,
					topK: 40,
					maxOutputTokens: 100,
					stopSequences: ["END"],
					seed: 1,
					presencePenalty: 0.1,
					frequencyPenalty: 0.2,
					reasoning: "low",
				},
				providerOptions: { openai },
			},
			{ model: "m" },
		);
		expect(prepared).toEqual({
			params: { reasoning: "low" },
			providerOptions: {
				openai: {
					...openai,
					store: false,
					include: ["reasoning.encrypted_content"],
				},
			},
		});
	});

	it("does not repeat the encrypted reasoning for chatgpt", () => {
		expect(
			providerDriver("chatgpt").prepareCall(
				{
					params: { temperature: 1 },
					providerOptions: {
						openai: { include: ["reasoning.encrypted_content"] },
					},
				},
				{ model: "m" },
			),
		).toEqual({
			params: {},
			providerOptions: {
				openai: { store: false, include: ["reasoning.encrypted_content"] },
			},
		});
	});
});

describe("compactThreshold", () => {
	const contextManagement = [{ type: "compaction", compactThreshold: 5000 }];

	it.each(["openai", "chatgpt"] as const)(
		"becomes the contextManagement of %s, replacing a configured one",
		(type) => {
			const prepare = (
				openai: JsonObject | undefined,
				compactThreshold?: number,
			) =>
				providerDriver(type).prepareCall(
					{
						params: undefined,
						providerOptions: openai === undefined ? undefined : { openai },
					},
					{
						model: "m",
						...(compactThreshold === undefined ? {} : { compactThreshold }),
					},
				).providerOptions?.openai;
			const configured = {
				contextManagement: [{ type: "compaction", compactThreshold: 1 }],
			};
			expect(prepare(undefined, 5000)).toMatchObject({ contextManagement });
			expect(prepare(configured, 5000)).toMatchObject({ contextManagement });
			expect(prepare(configured)).toMatchObject(configured);
			expect(prepare({})).not.toHaveProperty("contextManagement");
		},
	);

	it.each(["openai", "chatgpt"] as const)(
		"is not used for %s with compaction disabled, nor is a configured one",
		(type) => {
			const prepare = (openai: JsonObject) =>
				providerDriver(type).prepareCall(
					{ params: undefined, providerOptions: { openai } },
					{ model: "m", compactThreshold: 5000, disableCompaction: true },
				).providerOptions;
			const others = { textVerbosity: "low", serviceTier: "priority" };
			const prepared = prepare({ ...others, contextManagement });
			expect(prepared?.openai).toMatchObject(others);
			expect(prepared?.openai).not.toHaveProperty("contextManagement");
			expect(prepare(others)).toEqual(prepared);
		},
	);

	it.each(["anthropic", "google", "openai-compatible"] as const)(
		"is ignored for %s, and disabling compaction changes no other setting",
		(type) => {
			expect(
				providerDriver(type).prepareCall(structuredClone(call), {
					model: "m",
					compactThreshold: 5000,
					disableCompaction: true,
				}),
			).toEqual(call);
		},
	);
});

describe("prepareCall of anthropic", () => {
	const dropBlock = { prefixMismatchBehavior: "drop_block" };

	function prepare(
		anthropic: NonNullable<ProviderCall["providerOptions"]>[string] | undefined,
		{
			reasoning,
			model = "claude-opus-5-6",
			extraBody,
			disableCompaction,
		}: {
			reasoning?: ReasoningLevel;
			model?: string;
			extraBody?: JsonObject;
			disableCompaction?: boolean;
		} = {},
	) {
		const params = reasoning === undefined ? {} : { reasoning };
		const prepared = providerDriver("anthropic").prepareCall(
			{
				params,
				providerOptions: anthropic === undefined ? undefined : { anthropic },
			},
			{
				model,
				...(extraBody === undefined ? {} : { extraBody }),
				...(disableCompaction === undefined ? {} : { disableCompaction }),
			},
		);
		expect(prepared.params).toEqual(params);
		return prepared.providerOptions?.anthropic;
	}

	it.each([
		"claude-fable-5-1",
		"claude-fable-5-2",
		"claude-mythos-5-1",
		"claude-mythos-5-2",
		"claude-opus-5-5",
		"claude-opus-5-6",
		"claude-sonnet-5-5",
		"claude-sonnet-5-6",
		"claude-haiku-5-5",
		"claude-haiku-5-5-20260901",
		"claude-opus-5-6-latest",
	])("has invalidated thinking blocks dropped for %s", (model) => {
		expect(prepare(undefined, { model })).toEqual({
			thinking: { type: "adaptive", blockBinding: dropBlock },
		});
	});

	it.each([
		"claude-opus-5",
		"claude-opus-5-20260401",
		"claude-opus-5-55",
		"claude-sonnet-5",
		"claude-haiku-4-5",
		"claude-opus-4-8",
		"other-model",
	])("leaves calls to %s as they are", (model) => {
		expect(prepare(undefined, { model })).toBeUndefined();
		expect(prepare(undefined, { model, reasoning: "none" })).toBeUndefined();
		const options = { thinking: { type: "enabled", budgetTokens: 1024 } };
		expect(prepare(options, { model })).toEqual(options);
	});

	it.each([
		[{ type: "adaptive" }, {}],
		[{ type: "adaptive", display: "updates" }, { display: "updates" }],
		[{ display: "summarized" }, { display: "summarized" }],
		[{ type: "enabled", budgetTokens: 1024 }, {}],
	])("adds the block binding to thinking %j", (thinking, kept) => {
		expect(prepare({ thinking, effort: "low" })).toEqual({
			thinking: { type: "adaptive", ...kept, blockBinding: dropBlock },
			effort: "low",
		});
	});

	it.each([
		["claude-haiku-5-5", { type: "disabled" }],
		["claude-sonnet-5-5", { type: "disabled" }],
		["claude-sonnet-5-5", { type: "between_tools" }],
		["claude-opus-5-6", { type: "between_tools" }],
	])("sends no thinking back to %s with thinking %j", (model, thinking) => {
		const expected = { thinking, sendReasoning: false };
		expect(prepare({ thinking }, { model })).toEqual(expected);
		expect(prepare({ thinking }, { model, reasoning: "high" })).toEqual(
			expected,
		);
		expect(prepare({ thinking }, { model, reasoning: "none" })).toEqual(
			expected,
		);
	});

	it.each(["claude-haiku-5-5", "claude-sonnet-5-5"])(
		"sends no thinking back to %s with reasoning none",
		(model) => {
			expect(prepare(undefined, { model, reasoning: "none" })).toEqual({
				sendReasoning: false,
			});
		},
	);

	describe("for models that always think", () => {
		const binding = { type: "adaptive", blockBinding: dropBlock };
		const disabled = { type: "disabled" };

		it.each([
			"claude-fable-5-1",
			"claude-fable-5-2",
			"claude-mythos-5-1",
			"claude-mythos-5-2",
			"claude-mythos-5-2-20260901",
			"claude-opus-5-5",
			"claude-opus-5-6",
			"claude-opus-5-6-latest",
			"claude-sonnet-5-6",
		])("lowers the effort of %s instead, with the binding", (model) => {
			const expected = { effort: "low", thinking: binding };
			expect(prepare(undefined, { model, reasoning: "none" })).toEqual(
				expected,
			);
			expect(prepare({ thinking: disabled }, { model })).toEqual(expected);
			expect(
				prepare({ thinking: disabled }, { model, reasoning: "high" }),
			).toEqual(expected);
		});

		it.each([
			"claude-fable-5",
			"claude-fable-5-20260401",
			"claude-mythos-5",
			"claude-mythos-5-20260401",
			"claude-mythos-preview",
		])("lowers the effort of %s instead, without the binding", (model) => {
			const expected = { effort: "low" };
			expect(prepare(undefined, { model, reasoning: "none" })).toEqual(
				expected,
			);
			expect(prepare({ thinking: disabled }, { model })).toEqual(expected);
			expect(prepare(undefined, { model })).toBeUndefined();
			expect(prepare(undefined, { model, reasoning: "high" })).toBeUndefined();
			const betweenTools = { thinking: { type: "between_tools" } };
			expect(prepare(betweenTools, { model, reasoning: "none" })).toEqual(
				betweenTools,
			);
		});

		it.each(["claude-fable-5-3", "claude-mythos-5-12", "claude-sonnet-5-60"])(
			"leaves calls to %s as they are",
			(model) => {
				expect(
					prepare(undefined, { model, reasoning: "none" }),
				).toBeUndefined();
			},
		);

		it("prefers the configured effort", () => {
			const expected = { effort: "medium", thinking: binding };
			expect(prepare({ effort: "medium" }, { reasoning: "none" })).toEqual(
				expected,
			);
			expect(prepare({ effort: "medium", thinking: disabled })).toEqual(
				expected,
			);
			expect(
				prepare(
					{ effort: "medium", thinking: disabled },
					{ model: "claude-mythos-5" },
				),
			).toEqual({ effort: "medium" });
		});

		it("keeps the other options of thinking with reasoning none", () => {
			const thinking = { type: "adaptive", display: "summarized" };
			expect(prepare({ thinking }, { reasoning: "none" })).toEqual({
				effort: "low",
				thinking: { ...thinking, blockBinding: dropBlock },
			});
			expect(
				prepare({ thinking }, { model: "claude-fable-5", reasoning: "none" }),
			).toEqual({ effort: "low", thinking });
		});

		it("leaves thinking turned off by the extra body to it", () => {
			const settings = {
				reasoning: "none",
				extraBody: { thinking: disabled },
			} as const;
			expect(prepare(undefined, settings)).toEqual({ sendReasoning: false });
			expect(
				prepare(undefined, { ...settings, model: "claude-mythos-5" }),
			).toBeUndefined();
		});
	});

	it("sends no thinking back when the extra body turns thinking off", () => {
		expect(
			prepare(undefined, { extraBody: { thinking: { type: "disabled" } } }),
		).toEqual({ sendReasoning: false });
	});

	it("keeps the summaries the SDK asks for with a reasoning level", () => {
		const summarized = {
			type: "adaptive",
			display: "summarized",
			blockBinding: dropBlock,
		};
		const plain = { type: "adaptive", blockBinding: dropBlock };
		expect(prepare(undefined, { reasoning: "high" })).toEqual({
			thinking: summarized,
		});
		expect(prepare(undefined, { reasoning: "provider-default" })).toEqual({
			thinking: plain,
		});
		// The SDK ignores the level in these cases.
		expect(prepare({ effort: "low" }, { reasoning: "high" })).toEqual({
			effort: "low",
			thinking: plain,
		});
		expect(
			prepare({ thinking: { type: "adaptive" } }, { reasoning: "high" }),
		).toEqual({ thinking: plain });
	});

	it("prefers the configured blockBinding and sendReasoning", () => {
		const blockBinding = { prefixMismatchBehavior: "error" };
		expect(prepare({ thinking: { blockBinding } })).toEqual({
			thinking: { type: "adaptive", blockBinding },
		});
		expect(prepare({ sendReasoning: false })).toEqual({
			sendReasoning: false,
			thinking: { type: "adaptive", blockBinding: dropBlock },
		});
		expect(
			prepare(
				{ sendReasoning: true },
				{ model: "claude-haiku-5-5", reasoning: "none" },
			),
		).toEqual({ sendReasoning: true });
		expect(prepare({ sendReasoning: false }, { reasoning: "none" })).toEqual({
			sendReasoning: false,
			effort: "low",
			thinking: { type: "adaptive", blockBinding: dropBlock },
		});
	});

	it.each([null, "adaptive", { type: "unknown" }])(
		"leaves an invalid thinking %j for the SDK to report",
		(thinking) => {
			expect(prepare({ thinking })).toEqual({ thinking });
		},
	);

	describe("with compaction disabled", () => {
		const compact = {
			type: "compact_20260112",
			trigger: { type: "input_tokens", value: 50_000 },
		};
		const clearToolUses = { type: "clear_tool_uses_20250919" };
		const clearThinking = { type: "clear_thinking_20251015", keep: "all" };
		const others = { effort: "medium", sendReasoning: true };

		// One for each way the call is prepared.
		const calls: [string, JsonObject, ReasoningLevel | undefined][] = [
			["claude-sonnet-5-5", {}, undefined],
			["claude-sonnet-5-5", {}, "none"],
			["claude-sonnet-5-5", { thinking: { type: "disabled" } }, undefined],
			["claude-sonnet-5-5", { thinking: "invalid" }, undefined],
			["claude-opus-5-6", {}, "high"],
			["claude-opus-5-6", {}, "none"],
			["claude-mythos-5", {}, undefined],
			["claude-mythos-5", { thinking: { type: "disabled" } }, undefined],
			["claude-haiku-4-5", {}, undefined],
			["other-model", {}, "high"],
		];

		it.each(calls)(
			"asks %s with %j and reasoning %s for the other edits only",
			(model, thinking, reasoning) => {
				const options = { ...others, ...thinking };
				const settings = {
					model,
					...(reasoning === undefined ? {} : { reasoning }),
				};
				const disabled = { ...settings, disableCompaction: true };
				const managed = (...edits: JsonObject[]) => ({
					...options,
					contextManagement: { edits },
				});
				const mixed = managed(clearThinking, compact, clearToolUses);
				const kept = managed(clearThinking, clearToolUses);
				expect(prepare(mixed, disabled)).toEqual(prepare(kept, settings));
				expect(prepare(mixed, disabled)).toMatchObject({
					...others,
					contextManagement: { edits: [clearThinking, clearToolUses] },
				});

				const compactOnly = prepare(managed(compact), disabled);
				expect(compactOnly).toEqual(prepare(options, settings));
				expect(compactOnly).not.toHaveProperty("contextManagement");

				for (const enabled of [
					settings,
					{ ...settings, disableCompaction: false },
				]) {
					expect(prepare(mixed, enabled)).toMatchObject({
						...others,
						contextManagement: mixed.contextManagement,
					});
				}
			},
		);

		const summarize = { type: "summarize" };

		it.each(calls)(
			"asks %s with %j and reasoning %s for no summary",
			(model, thinking, reasoning) => {
				const options = { ...others, ...thinking };
				const settings = {
					model,
					...(reasoning === undefined ? {} : { reasoning }),
				};
				const disabled = { ...settings, disableCompaction: true };
				const summarizing = { ...options, compaction: summarize };
				expect(prepare(summarizing, disabled)).toEqual(
					prepare(options, settings),
				);
				for (const enabled of [
					settings,
					{ ...settings, disableCompaction: false },
				]) {
					expect(prepare(summarizing, enabled)).toMatchObject({
						...others,
						compaction: summarize,
					});
				}
			},
		);

		it.each<JsonObject>([
			{},
			{ contextManagement: null },
			{ contextManagement: "compact_20260112" },
			{ contextManagement: { edits: null } },
			{ contextManagement: { edits: [] } },
			{ contextManagement: { edits: [clearToolUses] } },
		])("removes `compaction` beside %j", (options) => {
			expect(
				prepare(
					{ ...options, compaction: summarize },
					{ model: "other-model", disableCompaction: true },
				),
			).toEqual(options);
		});

		it("removes `compaction` and the compaction edit together", () => {
			expect(
				prepare(
					{ compaction: summarize, contextManagement: { edits: [compact] } },
					{ model: "other-model", disableCompaction: true },
				),
			).toEqual({});
		});

		it.each<JsonValue>([
			null,
			"compact_20260112",
			[compact],
			{},
			{ edits: null },
			{ edits: compact },
			{ edits: [] },
			{ edits: [null, "compact_20260112"] },
		])("leaves %j for the SDK to report", (contextManagement) => {
			expect(
				prepare(
					{ contextManagement },
					{ model: "other-model", disableCompaction: true },
				),
			).toEqual({ contextManagement });
		});
	});
});
