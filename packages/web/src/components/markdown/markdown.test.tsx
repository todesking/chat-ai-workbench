import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { resolveLanguage } from "./highlighter.ts";
import { Markdown, splitBlocks } from "./markdown.tsx";

const SOURCE = `# Title

Some *text* with \`inline\` code and a [link](https://example.com).

## Section

- one
- two

> quoted

\`\`\`ts
const answer: number = 42;
\`\`\`

| Name | Value |
| ---- | ----- |
| a    | 1     |
| b    | 2     |
`;

describe("Markdown", () => {
	it("renders headings, lists, quotes, links and inline code", () => {
		render(<Markdown source={SOURCE} />);
		expect(
			screen.getByRole("heading", { level: 1, name: "Title" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { level: 2, name: "Section" }),
		).toBeInTheDocument();
		expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
			["one", "two"],
		);
		expect(screen.getByText("quoted").closest("blockquote")).not.toBeNull();
		expect(screen.getByRole("link", { name: "link" })).toHaveAttribute(
			"target",
			"_blank",
		);
		expect(screen.getByText("inline").tagName).toBe("CODE");
	});

	it("renders GFM tables", () => {
		render(<Markdown source={SOURCE} />);
		const table = screen.getByRole("table");
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((th) => th.textContent),
		).toEqual(["Name", "Value"]);
		expect(within(table).getAllByRole("row")).toHaveLength(3);
		expect(within(table).getByRole("cell", { name: "b" })).toBeInTheDocument();
	});

	it("renders code blocks and highlights them with Shiki", async () => {
		const { container } = render(<Markdown source={SOURCE} />);
		const code = container.querySelector("pre code");
		expect(code).not.toBeNull();
		expect(code).toHaveTextContent("const answer: number = 42;");
		expect(code).toHaveAttribute("data-language", "typescript");
		expect(screen.getByText("ts")).toBeInTheDocument();

		await waitFor(
			() => {
				const tokens = code?.querySelectorAll("span[style]") ?? [];
				expect(tokens.length).toBeGreaterThan(0);
			},
			{ timeout: 5000 },
		);
		const keyword = Array.from(code?.querySelectorAll("span") ?? []).find(
			(span) => span.textContent === "const",
		);
		expect(keyword?.getAttribute("style")).toMatch(/--shiki-light:\s*#/i);
		expect(keyword?.getAttribute("style")).toMatch(/--shiki-dark:\s*#/i);
		expect(code).toHaveTextContent("const answer: number = 42;");
	});

	it("copies the code with the copy button", async () => {
		const user = userEvent.setup();
		render(<Markdown source={"```ts\nconst a = 1;\nconst b = 2;\n```"} />);
		await user.click(screen.getByRole("button", { name: "Copy code" }));
		expect(await navigator.clipboard.readText()).toBe(
			"const a = 1;\nconst b = 2;",
		);
		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
	});

	it("keeps unknown languages as plain text", () => {
		const { container } = render(
			<Markdown source={"```brainfuck\n+++.\n```"} />,
		);
		const code = container.querySelector("pre code");
		expect(code).toHaveTextContent("+++.");
		expect(code).not.toHaveAttribute("data-language");
	});
});

describe("splitBlocks", () => {
	it("splits top-level blocks", () => {
		expect(splitBlocks("# A\n\ntext\n\n```js\nx\n\ny\n```\n")).toEqual([
			"# A",
			"text",
			"```js\nx\n\ny\n```",
		]);
	});

	it("keeps an unterminated code fence in one block", () => {
		expect(splitBlocks("intro\n\n```py\nprint(1)\n\n")).toEqual([
			"intro",
			"```py\nprint(1)\n\n",
		]);
	});

	it("does not split documents with definitions", () => {
		const source = "see [x]\n\n[x]: https://example.com\n";
		expect(splitBlocks(source)).toEqual([source]);
	});
});

describe("resolveLanguage", () => {
	it("resolves aliases and rejects unknown languages", () => {
		expect(resolveLanguage("TS")).toBe("typescript");
		expect(resolveLanguage("sh")).toBe("bash");
		expect(resolveLanguage("rust")).toBe("rust");
		expect(resolveLanguage("brainfuck")).toBeUndefined();
		expect(resolveLanguage(undefined)).toBeUndefined();
	});
});
