import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../shared/json-value.ts";
import { ProviderTypeSchema } from "../../shared/providers.ts";
import type { ReasoningLevel } from "../../shared/settings.ts";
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

describe("prepareCall of anthropic", () => {
	const dropBlock = { prefixMismatchBehavior: "drop_block" };

	function prepare(
		anthropic: NonNullable<ProviderCall["providerOptions"]>[string] | undefined,
		{
			reasoning,
			model = "claude-opus-5-6",
			extraBody,
		}: {
			reasoning?: ReasoningLevel;
			model?: string;
			extraBody?: JsonObject;
		} = {},
	) {
		const params = reasoning === undefined ? {} : { reasoning };
		const prepared = providerDriver("anthropic").prepareCall(
			{
				params,
				providerOptions: anthropic === undefined ? undefined : { anthropic },
			},
			{ model, ...(extraBody === undefined ? {} : { extraBody }) },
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
		"claude-fable-5",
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

	it.each([{ type: "disabled" }, { type: "between_tools" }])(
		"sends no thinking back with thinking %j",
		(thinking) => {
			expect(prepare({ thinking })).toEqual({ thinking, sendReasoning: false });
			expect(prepare({ thinking }, { reasoning: "high" })).toEqual({
				thinking,
				sendReasoning: false,
			});
		},
	);

	it("sends no thinking back with reasoning none", () => {
		expect(prepare(undefined, { reasoning: "none" })).toEqual({
			sendReasoning: false,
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
		expect(prepare({ sendReasoning: true }, { reasoning: "none" })).toEqual({
			sendReasoning: true,
		});
	});

	it.each([null, "adaptive", { type: "unknown" }])(
		"leaves an invalid thinking %j for the SDK to report",
		(thinking) => {
			expect(prepare({ thinking })).toEqual({ thinking });
		},
	);
});
