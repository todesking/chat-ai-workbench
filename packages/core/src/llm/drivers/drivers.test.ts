import { describe, expect, it } from "vitest";
import { ProviderTypeSchema } from "../../shared/providers.ts";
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
