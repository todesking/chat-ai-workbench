import { describe, expect, it } from "vitest";
import {
	APP_EVENT_TYPES,
	type AppEvent,
	AppEventSchema,
} from "./app-events.ts";

const events: AppEvent[] = [
	{ type: "conversation", id: "c", detail: true },
	{ type: "generation", id: "g", conversationId: "c" },
	{ type: "project", projectId: "p" },
	{ type: "config" },
	{ type: "chatgpt", provider: "p" },
];

describe("AppEventSchema", () => {
	it("accepts every event type", () => {
		for (const event of events) {
			expect(AppEventSchema.parse(event)).toEqual(event);
		}
		expect(APP_EVENT_TYPES).toEqual(events.map((event) => event.type));
	});

	it("rejects unknown types and missing fields", () => {
		for (const event of [
			{ type: "other" },
			{ type: "conversation", id: "c" },
			{ type: "generation", id: "g" },
			{ type: "project" },
			{ type: "chatgpt" },
		]) {
			expect(AppEventSchema.safeParse(event).success).toBe(false);
		}
	});
});
