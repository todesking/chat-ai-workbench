import type { GenerationEvent, ToolCallPart } from "@caw/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { GenerationEventBuffer } from "./events.ts";
import { GenerationOutput } from "./output.ts";

// What the recorder and the subscribers were told, in order.
let log: string[];
let events: GenerationEvent[];
let output: GenerationOutput;

beforeEach(() => {
	log = [];
	events = [];
	const recorder = {
		contentChanged: () => log.push("content"),
		llmCallChanged: (call: number) => log.push(`call ${call}`),
		toolRunChanged: (seq: number) => log.push(`run ${seq}`),
	};
	const buffer = new GenerationEventBuffer();
	buffer.subscribe({
		onEvent: (event) => {
			log.push(event.type);
			events.push(event);
		},
		onEnd: () => {},
	});
	output = new GenerationOutput(recorder, buffer);
});

function toolCall(toolCallId: string): ToolCallPart {
	return { type: "tool-call", toolCallId, toolName: "t", input: { a: 1 } };
}

describe("GenerationOutput", () => {
	it("tells the recorder of a change before sending its event", () => {
		const call = output.startLlmCall({
			startedAt: 0,
			context: { system: [], messages: [], tools: [] },
		});
		const text = output.startPart("text");
		output.appendText(text, "a");
		output.endPart(text, { p: { id: "x" } });
		output.addPart(toolCall("a"));
		output.setUsage(call, { inputTokens: 1 }, undefined);
		expect(log).toEqual([
			...["call 0", "llm-call-start"],
			...["content", "part-start"],
			...["content", "delta"],
			...["content", "part-end"],
			...["content", "part"],
			...["call 0", "usage"],
		]);
	});

	it("sends copies of the parts", () => {
		const part = toolCall("a");
		output.addPart(part);
		part.toolName = "changed";
		expect(events).toMatchObject([{ type: "part", part: toolCall("a") }]);
	});

	it("streams text only into the parts started for it", () => {
		const position = output.addPart(toolCall("a"));
		log.length = 0;
		output.appendText(position, "a");
		output.endPart(position, undefined);
		output.appendText(position + 1, "a");
		expect(log).toEqual([]);
		expect(output.parts).toEqual([toolCall("a")]);
	});

	it("replaces the IDs of tool calls that the input or the output has", () => {
		output.reserveInputIds([toolCall("input")]);
		output.addPart(toolCall("output"));
		expect(output.uniqueToolCallId("new")).toBe("new");
		expect(output.uniqueToolCallId("input")).toMatch(/^call_[0-9a-f]{32}$/);
		expect(output.uniqueToolCallId("output")).toMatch(/^call_[0-9a-f]{32}$/);
	});

	it("numbers the sources of tool calls after those of the input", () => {
		output.reserveInputIds([]);
		expect([output.takeSourceTurn(), output.takeSourceTurn()]).toEqual([0, 1]);
		output.reserveInputIds([
			{ type: "source", sourceId: "turn5search0", title: "A" },
		]);
		expect([output.takeSourceTurn(), output.takeSourceTurn()]).toEqual([6, 7]);
	});
});
