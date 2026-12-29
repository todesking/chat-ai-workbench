import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown.tsx";

vi.mock("./mermaid.ts", () => ({
	renderMermaid: vi.fn(async () => "<svg></svg>"),
	MermaidRenderError: class extends Error {},
}));

const wrapButtons = () =>
	screen.queryAllByRole("button", { name: "Wrap lines" });

describe("wrapping the lines of a code block", () => {
	it("is switched on and off with the button", async () => {
		const user = userEvent.setup();
		const { container } = render(
			<Markdown source={"```ts\nconst a = 1;\n```"} />,
		);
		const pre = container.querySelector("pre");
		const button = screen.getByRole("button", { name: "Wrap lines" });
		expect(button).toHaveAttribute("aria-pressed", "false");
		expect(pre).toHaveClass("overflow-x-auto");
		expect(pre).not.toHaveClass("whitespace-pre-wrap");

		await user.click(button);
		expect(button).toHaveAttribute("aria-pressed", "true");
		expect(pre).toHaveClass("whitespace-pre-wrap", "wrap-anywhere");
		expect(pre).not.toHaveClass("overflow-x-auto");

		await user.click(button);
		expect(button).toHaveAttribute("aria-pressed", "false");
		expect(pre).toHaveClass("overflow-x-auto");
		expect(pre).not.toHaveClass("whitespace-pre-wrap", "wrap-anywhere");
	});

	it("is switched for each block by itself", async () => {
		const user = userEvent.setup();
		const { container } = render(
			<Markdown source={"```\none\n```\n\n```\ntwo\n```"} />,
		);
		const [first, second] = screen.getAllByRole("button", {
			name: "Wrap lines",
		});
		const [firstPre, secondPre] = container.querySelectorAll("pre");

		if (second === undefined) throw new Error("No second button");
		await user.click(second);
		expect(first).toHaveAttribute("aria-pressed", "false");
		expect(firstPre).not.toHaveClass("whitespace-pre-wrap");
		expect(second).toHaveAttribute("aria-pressed", "true");
		expect(secondPre).toHaveClass("whitespace-pre-wrap");
	});

	it("is not offered while a diagram is shown instead of the code", async () => {
		const user = userEvent.setup();
		const { container } = render(
			<Markdown source={"```mermaid\nflowchart LR\n  A --> B\n```"} />,
		);
		await waitFor(() =>
			expect(
				container.querySelector("[data-mermaid-diagram] svg"),
			).not.toBeNull(),
		);
		expect(wrapButtons()).toHaveLength(0);

		await user.click(screen.getByRole("button", { name: "Source" }));
		expect(wrapButtons()).toHaveLength(1);
		await user.click(screen.getByRole("button", { name: "Diagram" }));
		expect(wrapButtons()).toHaveLength(0);
	});
});
