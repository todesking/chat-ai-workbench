import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
	ActivityItem,
	ToolCallPart,
	ToolResultPart,
} from "../../lib/tool-parts.ts";
import { ActivityGroup } from "./activity-group.tsx";

function reasoning(text: string, index: number): ActivityItem {
	return { kind: "reasoning", part: { type: "reasoning", text }, index };
}

function tool(
	toolName: string,
	index: number,
	result?: { isError: boolean },
): ActivityItem {
	const toolCallId = `c${index}`;
	const call: ToolCallPart = {
		type: "tool-call",
		toolCallId,
		toolName,
		input: {},
	};
	const part: ToolResultPart | undefined =
		result === undefined
			? undefined
			: {
					type: "tool-result",
					toolCallId,
					toolName,
					isError: result.isError,
					output: {},
				};
	return { kind: "tool", call, result: part, index };
}

const done = { isError: false };

function renderGroup(items: readonly ActivityItem[], generating: boolean) {
	const client = new QueryClient();
	const view = (generating_: boolean) => (
		<QueryClientProvider client={client}>
			<ActivityGroup items={items} generating={generating_} />
		</QueryClientProvider>
	);
	const result = render(view(generating));
	return {
		...result,
		setGenerating: (value: boolean) => result.rerender(view(value)),
	};
}

function header() {
	const button = screen.getAllByRole("button")[0];
	if (button === undefined) throw new Error("no header");
	return button;
}

describe("ActivityGroup", () => {
	it("summarizes reasoning and the tools with their counts", () => {
		renderGroup(
			[
				reasoning("a", 0),
				tool("web_fetch", 1, done),
				reasoning("b", 2),
				tool("lookup", 3, done),
				tool("web_fetch", 4, done),
			],
			false,
		);
		expect(header()).toHaveTextContent("Reasoning · web_fetch ×2 · lookup");
	});

	it("shows the status that needs the most attention", () => {
		const { unmount } = renderGroup(
			[tool("a", 0, { isError: true }), tool("b", 1)],
			true,
		);
		expect(header()).toHaveTextContent("Running");
		unmount();

		const failed = renderGroup(
			[tool("a", 0, done), tool("b", 1, { isError: true })],
			false,
		);
		expect(header()).toHaveTextContent("Error ×1");
		failed.unmount();

		renderGroup(
			[tool("a", 0, { isError: true }), tool("b", 1, { isError: true })],
			false,
		);
		expect(header()).toHaveTextContent("Error ×2");
		cleanup();

		renderGroup([reasoning("a", 0), tool("a", 1, done)], false);
		expect(header()).not.toHaveTextContent(/Running|Error|Aborted|Done/);
	});

	it("shows reasoning without a collapsible of its own when opened", async () => {
		const { container } = renderGroup(
			[reasoning("First *thought*", 0), reasoning("Second", 1)],
			false,
		);
		await userEvent.click(header());
		expect(screen.getByText("thought").tagName).toBe("EM");
		expect(screen.getByText("Second")).toBeInTheDocument();
		expect(container.querySelector("details, summary")).toBeNull();
	});

	it("is open while generating and closes when the reply is done", () => {
		const { setGenerating } = renderGroup([reasoning("Thinking", 0)], true);
		expect(header()).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Thinking")).toBeInTheDocument();
		setGenerating(false);
		expect(header()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Thinking")).toBeNull();
	});

	it("starts closed for a finished reply", () => {
		renderGroup([reasoning("Thinking", 0)], false);
		expect(header()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Thinking")).toBeNull();
	});

	it("keeps a group closed by hand while generating closed", async () => {
		const { setGenerating } = renderGroup([reasoning("Thinking", 0)], true);
		await userEvent.click(header());
		expect(header()).toHaveAttribute("aria-expanded", "false");
		setGenerating(false);
		expect(header()).toHaveAttribute("aria-expanded", "false");
	});

	it("keeps a group opened by hand after the reply is done open", async () => {
		const { setGenerating } = renderGroup([reasoning("Thinking", 0)], true);
		setGenerating(false);
		await userEvent.click(header());
		expect(header()).toHaveAttribute("aria-expanded", "true");
		setGenerating(false);
		expect(header()).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Thinking")).toBeInTheDocument();
	});
});
