import { screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type {
	GenerationRaw,
	GenerationSnapshot,
	LlmCallTokens,
	ModelContext,
	ModelContextMessage,
	ModelContextPart,
} from "../../api/types.ts";
import { generation, llmCall, toolRun } from "../../test-fixtures.ts";
import { type ApiRoute, type mockApi, Reply } from "../../test-utils.tsx";

const presetSettings = {
	provider: "p",
	model: "model-1",
	system: "Be brief",
	params: { temperature: 0.5 },
};

export function raw(
	call: number,
	attempts: GenerationRaw["attempts"] = [],
	requestBody: string | null = null,
): GenerationRaw {
	return { generationId: "g1", call, requestBody, attempts };
}

// A reply given the messages of `context`, with the settings of the preset that
// `routes` serves.
export function snapshot(
	overrides: Partial<GenerationSnapshot> = {},
): GenerationSnapshot {
	const usage = { inputTokens: 10, outputTokens: 20, totalTokens: 30 };
	return generation.snapshot("g1", {
		settings: { ...presetSettings, presetId: "p1" },
		providerSnapshot: { type: "openai", baseURL: "https://api.example.com" },
		inputMessageIds: ["u1", "a1", "u2"],
		messageId: "a2",
		output: [{ type: "text", text: "Second **answer**" }],
		purpose: "reply",
		status: "complete",
		finishReason: "stop",
		startedAt: 1000,
		finishedAt: 2500,
		usage,
		llmCalls: [llmCall({ usage })],
		...overrides,
	});
}

export function textPart(
	messageId: string,
	part: number,
	text: string,
): ModelContextPart {
	return { ref: { message: messageId, part }, part: { type: "text", text } };
}

export function contextMessage(
	role: ModelContextMessage["role"],
	messageId: string,
	text: string,
): ModelContextMessage {
	return { role, messageId, parts: [textPart(messageId, 0, text)] };
}

export const firstQuestion = contextMessage(
	"user",
	"u1",
	"First question\nwith two lines",
);

export const context: ModelContext = {
	system: [{ source: "settings", text: "Be brief" }],
	tools: [],
	messages: [
		firstQuestion,
		contextMessage("assistant", "a1", "First **answer**"),
		contextMessage("user", "u2", "Second question"),
	],
};

export function routes(
	shown: () => GenerationSnapshot | Reply,
	callContext: (
		call: number,
	) => ModelContext | Reply | Promise<ModelContext> = () => context,
	// No estimates by default; the steps are shown without token counts.
	callTokens: (
		call: number,
	) => LlmCallTokens | Reply | Promise<LlmCallTokens> = () =>
		new Reply(404, { error: { code: "not_found", message: "Not found" } }),
): ApiRoute[] {
	return [
		["GET", /^\/api\/generations\/([^/]+)$/, () => shown()],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/tokens$/,
			({ params: [n] }) => callTokens(Number(n)),
		],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/context$/,
			({ params: [n] }) => callContext(Number(n)),
		],
		[
			"GET",
			/^\/api\/generations\/[^/]+\/calls\/(\d+)\/raw$/,
			({ params: [n] }) => raw(Number(n)),
		],
		[
			"GET",
			/^\/api\/presets$/,
			() => [{ id: "p1", name: "Preset One", settings: presetSettings }],
		],
	];
}

export function field(region: HTMLElement, label: string) {
	const term = within(region).getByText(label, { selector: "dt" });
	return term.nextElementSibling?.textContent;
}

export function rawPaths(api: ReturnType<typeof mockApi>) {
	return api.requests.map((r) => r.path).filter((p) => p.endsWith("/raw"));
}

export async function overview() {
	return within(await screen.findByRole("tabpanel"));
}

export async function openSteps(user: Pick<UserEvent, "click"> = userEvent) {
	await user.click(screen.getByRole("tab", { name: "Steps" }));
}

export async function openInput() {
	await openSteps();
	return screen.findByRole("list", { name: "Input" });
}

export async function openRaw(user: Pick<UserEvent, "click"> = userEvent) {
	await openSteps(user);
	await user.click(await screen.findByRole("tab", { name: "Raw data" }));
}

export async function chooseStep(
	label: string,
	user: Pick<UserEvent, "click"> = userEvent,
) {
	await user.click(screen.getByRole("combobox", { name: "Step" }));
	await user.click(await screen.findByRole("option", { name: label }));
}

export function contextPaths(api: ReturnType<typeof mockApi>) {
	return api.requests.map((r) => r.path).filter((p) => p.endsWith("/context"));
}

export const fetchCall = (id: string, url: string) => ({
	type: "tool-call" as const,
	toolCallId: id,
	toolName: "web_fetch",
	input: { url },
});

export const fetchResult = (id: string, title: string) => ({
	type: "tool-result" as const,
	toolCallId: id,
	toolName: "web_fetch",
	isError: false,
	output: { title },
});

// Two LLM calls asking for web_fetch, then the answer.
export const toolOutput = [
	fetchCall("t1", "https://example.com/a"),
	fetchResult("t1", "Page A"),
	fetchCall("t2", "https://example.com/b"),
	fetchResult("t2", "Page B"),
	{ type: "text" as const, text: "The final answer" },
];

export const toolCalls = [
	llmCall({ finishedAt: 1200, finishReason: "tool-calls", outputEnd: 1 }),
	llmCall({
		call: 1,
		startedAt: 1400,
		finishedAt: 1600,
		finishReason: "tool-calls",
		outputStart: 2,
		outputEnd: 3,
	}),
	llmCall({
		call: 2,
		startedAt: 1800,
		finishReason: "stop",
		outputStart: 4,
		outputEnd: 5,
	}),
];

export const toolRuns = [
	toolRun({ toolCallId: "t1", callPart: 0, resultPart: 1, finishedAt: 1300 }),
	toolRun({
		call: 1,
		toolCallId: "t2",
		callPart: 2,
		resultPart: 3,
		finishedAt: 1700,
	}),
];

export const question = contextMessage("user", "u1", "Look these up");

// What each LLM call was given: the question and the output so far.
export function toolContext(call: number): ModelContext {
	const outputParts = toolOutput
		.slice(0, call * 2)
		.map((part, index) => ({ ref: { output: index }, part }));
	return {
		system: [{ source: "settings", text: "Be brief" }],
		tools: [
			{
				name: "web_fetch",
				description: "Fetch a web page",
				inputSchema: { type: "object" },
			},
		],
		toolChoice: "auto",
		messages:
			outputParts.length === 0
				? [question]
				: [
						question,
						{ role: "assistant", messageId: null, parts: outputParts },
					],
	};
}

export function toolSnapshot(overrides: Partial<GenerationSnapshot> = {}) {
	return snapshot({
		output: toolOutput,
		llmCalls: toolCalls,
		toolRuns,
		...overrides,
	});
}
