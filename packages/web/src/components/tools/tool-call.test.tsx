import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ToolCallPart, ToolResultPart } from "../../lib/tool-parts.ts";
import { ToolCall } from "./tool-call.tsx";

const call: ToolCallPart = {
	type: "tool-call",
	toolCallId: "c1",
	toolName: "web_fetch",
	input: { url: "https://example.com/a" },
};

function result(output: Record<string, unknown>): ToolResultPart {
	return {
		type: "tool-result",
		toolCallId: "c1",
		toolName: "web_fetch",
		isError: false,
		output: { finalUrl: "https://example.com/a", title: "A", ...output },
	};
}

function renderCall(part: ToolResultPart) {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ToolCall call={call} result={part} generating={false} />
		</QueryClientProvider>,
	);
}

describe("ToolCall", () => {
	it("shows Cached with the fetch time for a cached result", () => {
		renderCall(result({ cached: true, fetchedAt: "2026-11-29T00:00:00.000Z" }));
		expect(screen.getByText("Cached")).toHaveAttribute(
			"title",
			"Used a cached fetch result from 2026-11-29T00:00:00.000Z",
		);
	});

	it("does not show Cached for a fresh result", () => {
		renderCall(result({ cached: false }));
		expect(screen.queryByText("Cached")).toBeNull();
	});
});
