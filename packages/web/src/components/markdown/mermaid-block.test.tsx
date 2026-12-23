import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown.tsx";
import { MermaidRenderError, renderMermaid } from "./mermaid.ts";
import { quoteOfRange } from "./source-selection.ts";

vi.mock("./mermaid.ts", () => ({
	renderMermaid: vi.fn(),
	MermaidRenderError: class extends Error {},
}));

const renderMock = vi.mocked(renderMermaid);

const DIAGRAM = "flowchart LR\n  A --> B";
const BLOCK = `\`\`\`mermaid\n${DIAGRAM}\n\`\`\``;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>A to B</text></svg>';

function diagramOf(container: Element) {
	return container.querySelector("[data-mermaid-diagram] svg");
}

describe("Mermaid code blocks", () => {
	beforeEach(() => {
		renderMock.mockReset();
		renderMock.mockResolvedValue(SVG);
	});

	afterEach(() => {
		delete document.documentElement.dataset.theme;
		document.getSelection()?.removeAllRanges();
	});

	it("draws the diagram and switches to its source", async () => {
		const user = userEvent.setup();
		const { container } = render(
			<Markdown source={`Before\n\n${BLOCK}\n\nAfter`} />,
		);
		await waitFor(() => expect(diagramOf(container)).not.toBeNull());
		expect(renderMock).toHaveBeenCalledWith(DIAGRAM, "light");
		expect(container.querySelector("pre code")).toBeNull();
		expect(screen.getByRole("button", { name: "Diagram" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);

		await user.click(screen.getByRole("button", { name: "Source" }));
		expect(container.querySelector("pre code")).toHaveTextContent(
			"flowchart LR A --> B",
		);
		expect(diagramOf(container)).toBeNull();

		await user.click(screen.getByRole("button", { name: "Diagram" }));
		expect(diagramOf(container)).not.toBeNull();
		expect(renderMock).toHaveBeenCalledTimes(1);
	});

	it("shows the source and the error when the diagram cannot be drawn", async () => {
		renderMock.mockRejectedValue(
			new MermaidRenderError("Parse error on line 2: unexpected '-->'"),
		);
		const { container } = render(<Markdown source={BLOCK} />);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Could not draw the diagram: Parse error on line 2: unexpected '-->'",
		);
		expect(container.querySelector("pre code")).toHaveTextContent(
			"flowchart LR A --> B",
		);
		expect(diagramOf(container)).toBeNull();
	});

	it("waits for the closing fence while streaming", async () => {
		const open = `Look:\n\n\`\`\`mermaid\n${DIAGRAM}`;
		const { container, rerender } = render(
			<Markdown source={open} streaming />,
		);
		expect(
			screen.getByText("Diagram (waiting for the end of the block)…"),
		).toBeInTheDocument();
		rerender(<Markdown source={`${open}\n  B --> C`} streaming />);
		expect(
			screen.getByText("Diagram (waiting for the end of the block)…"),
		).toBeInTheDocument();
		expect(renderMock).not.toHaveBeenCalled();

		rerender(<Markdown source={`${open}\n\`\`\``} streaming />);
		await waitFor(() => expect(diagramOf(container)).not.toBeNull());
		expect(renderMock).toHaveBeenCalledTimes(1);
		expect(renderMock).toHaveBeenCalledWith(DIAGRAM, "light");
	});

	it("draws a block left open once the source is no longer streaming", async () => {
		const open = `\`\`\`mermaid\n${DIAGRAM}`;
		const { container, rerender } = render(
			<Markdown source={open} streaming />,
		);
		expect(
			screen.getByText("Diagram (waiting for the end of the block)…"),
		).toBeInTheDocument();
		rerender(<Markdown source={open} />);
		await waitFor(() => expect(diagramOf(container)).not.toBeNull());
		expect(renderMock).toHaveBeenCalledWith(DIAGRAM, "light");
	});

	it("draws closed blocks inside lists and quotes while streaming", async () => {
		const source = [
			"- Item",
			"",
			"  ```mermaid",
			"  flowchart LR",
			"    A --> B",
			"  ```",
			"",
			"> ```mermaid",
			"> flowchart LR",
			">   A --> B",
			"> ```",
			"",
			"Still writing",
		].join("\n");
		const { container } = render(<Markdown source={source} streaming />);
		await waitFor(() =>
			expect(
				container.querySelectorAll("[data-mermaid-diagram] svg"),
			).toHaveLength(2),
		);
		expect(
			screen.queryByText("Diagram (waiting for the end of the block)…"),
		).toBeNull();
	});

	it("does not draw diagrams in Markdown without diagrams", async () => {
		const { container } = render(<Markdown source={BLOCK} diagrams={false} />);
		expect(container.querySelector("pre code")).toHaveTextContent(
			"flowchart LR A --> B",
		);
		expect(screen.queryByRole("button", { name: "Diagram" })).toBeNull();
		await act(async () => {});
		expect(renderMock).not.toHaveBeenCalled();
	});

	it("draws again in the dark theme when the color scheme changes", async () => {
		const { container } = render(<Markdown source={BLOCK} />);
		await waitFor(() => expect(diagramOf(container)).not.toBeNull());
		renderMock.mockResolvedValue(
			'<svg xmlns="http://www.w3.org/2000/svg"><text>dark</text></svg>',
		);
		document.documentElement.dataset.theme = "dark";
		await waitFor(() => expect(diagramOf(container)).toHaveTextContent("dark"));
		expect(renderMock).toHaveBeenLastCalledWith(DIAGRAM, "dark");
	});

	it("quotes the whole block from a selection in the diagram and keeps the mark button", async () => {
		const user = userEvent.setup();
		const source = `Intro\n\n${BLOCK}`;
		const start = source.indexOf("```");
		const { container } = render(
			<Markdown
				source={source}
				sourcePositions
				marks={[{ start, end: source.length, id: "m1", label: "Aside: m1" }]}
			/>,
		);
		await waitFor(() => expect(diagramOf(container)).not.toBeNull());
		expect(screen.getByRole("button", { name: "Aside: m1" })).toBeVisible();

		const text = diagramOf(container)?.querySelector("text")?.firstChild;
		if (text == null) throw new Error("no diagram text");
		const range = document.createRange();
		range.setStart(text, 1);
		range.setEnd(text, 3);
		expect(quoteOfRange(range)?.quote).toBe(BLOCK);

		await user.click(screen.getByRole("button", { name: "Source" }));
		const code = container.querySelector("pre code")?.firstChild;
		if (code == null) throw new Error("no code");
		const codeRange = document.createRange();
		codeRange.selectNodeContents(code);
		expect(quoteOfRange(codeRange)?.quote).toBe(DIAGRAM);
	});
});
