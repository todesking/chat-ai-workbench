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

describe("Markdown math", () => {
	it("renders $$ text math, $$ blocks, \\[...\\] and \\(...\\) with KaTeX", () => {
		const { container } = render(
			<Markdown
				source={
					"Inline $$x^2$$ and \\(y_1\\).\n\n$$\n\\frac{a}{b}\n$$\n\nThen\n\n\\[\nz = 1\n\\]\n"
				}
			/>,
		);
		const displays = container.querySelectorAll(".katex-display");
		expect(displays).toHaveLength(2);
		const inline = Array.from(container.querySelectorAll(".katex")).filter(
			(element) => element.closest(".katex-display") === null,
		);
		expect(inline).toHaveLength(2);
		const tex = Array.from(
			container.querySelectorAll('annotation[encoding="application/x-tex"]'),
		).map((element) => element.textContent);
		expect(tex).toEqual(["x^2", "y_1", "\\frac{a}{b}", "z = 1"]);
		expect(container.querySelector("pre")).toBeNull();
		expect(container.querySelector("code")).toBeNull();
		expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
	});

	it("keeps single dollars as text", () => {
		const { container } = render(
			<Markdown source={"Use $x^2$ here.\n\nIt costs $5 and $10."} />,
		);
		expect(container.querySelector(".katex")).toBeNull();
		expect(screen.getByText("Use $x^2$ here.")).toBeInTheDocument();
		expect(screen.getByText("It costs $5 and $10.")).toBeInTheDocument();
	});

	it("shows math with syntax errors without throwing", () => {
		const { container } = render(
			<Markdown source={"Broken $$\\frac{a$$ math\n\n$$\n\\left( x\n$$\n"} />,
		);
		const errors = container.querySelectorAll(".katex-error");
		expect(errors).toHaveLength(2);
		expect(errors[0]).toHaveTextContent("\\frac{a");
		expect(errors[0]?.getAttribute("style")).toContain("var(--destructive)");
	});

	it("does not turn \\( inside code into math", () => {
		const { container } = render(
			<Markdown source={"Write `\\(x\\)`.\n\n```tex\n\\[y\\]\n```\n"} />,
		);
		expect(container.querySelector(".katex")).toBeNull();
		expect(screen.getByText("\\(x\\)").tagName).toBe("CODE");
		expect(container.querySelector("pre code")).toHaveTextContent("\\[y\\]");
	});
});

describe("Markdown CJK emphasis", () => {
	it("emphasizes text next to Japanese characters and punctuation", () => {
		const { container } = render(
			<Markdown
				source={
					"山田**「こんにちは」**と言った。\n\nこれは*「強調」*です。\n\nそれは~~「誤り」~~でした。"
				}
			/>,
		);
		expect(container.querySelector("strong")).toHaveTextContent(
			"「こんにちは」",
		);
		expect(container.querySelector("em")).toHaveTextContent("「強調」");
		expect(container.querySelector("del")).toHaveTextContent("「誤り」");
	});

	it("works together with math", () => {
		const { container } = render(
			<Markdown source={"値は**「\\(x^2\\)」**です。"} />,
		);
		const strong = container.querySelector("strong");
		expect(strong).not.toBeNull();
		expect(strong?.querySelector(".katex")).not.toBeNull();
	});
});

describe("splitBlocks", () => {
	it("renders images by default", () => {
		const { container } = render(
			<Markdown source="![A cat](https://example.com/cat.png)" />,
		);
		expect(screen.getByRole("img", { name: "A cat" })).toHaveAttribute(
			"src",
			"https://example.com/cat.png",
		);
		expect(container.querySelector("a")).toBeNull();
	});

	it("shows images as links with their alt text when images are off", () => {
		const { container } = render(
			<Markdown
				images={false}
				source={[
					"![A cat](https://example.com/cat.png) and ![](https://example.com/dog.png)",
					"",
					"[![Badge](https://example.com/badge.svg)](https://example.com/project)",
					"",
					"![bad](javascript:alert(1))",
				].join("\n")}
			/>,
		);
		expect(container.querySelector("img")).toBeNull();
		const cat = screen.getByRole("link", { name: "A cat" });
		expect(cat).toHaveAttribute("href", "https://example.com/cat.png");
		expect(cat).toHaveAttribute("target", "_blank");
		// Without alt text the link is labelled with the URL.
		expect(
			screen.getByRole("link", { name: "https://example.com/dog.png" }),
		).toHaveAttribute("href", "https://example.com/dog.png");
		// An image inside a link becomes the link's text.
		expect(screen.getByRole("link", { name: "Badge" })).toHaveAttribute(
			"href",
			"https://example.com/project",
		);
		expect(container.querySelectorAll("a a")).toHaveLength(0);
		// Unsafe URLs are dropped as for any link.
		expect(screen.getByText("bad").getAttribute("href") ?? "").not.toContain(
			"javascript",
		);
	});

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

	it("keeps a $$ math block with blank lines in one block", () => {
		expect(splitBlocks("intro\n\n$$\na\n\nb\n$$\n\nafter")).toEqual([
			"intro",
			"$$\na\n\nb\n$$",
			"after",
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
