import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { resolveLanguage } from "./highlighter.ts";
import { Markdown, splitBlocks } from "./markdown.tsx";
import { quoteOfRange } from "./source-selection.ts";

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

	it("keeps escaped brackets as text without mathDelimiters", () => {
		const { container } = render(
			<Markdown
				source={"a \\[note 2\\] b \\(c\\)\n\n$$x$$"}
				mathDelimiters={false}
			/>,
		);
		const paragraph = screen.getByText("a [note 2] b (c)");
		expect(paragraph.tagName).toBe("P");
		expect(
			container.querySelector('annotation[encoding="application/x-tex"]'),
		).toHaveTextContent("x");
		expect(container.querySelectorAll(".katex")).toHaveLength(1);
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

	it("keeps the rows after a cell with \\[...\\] in the table", () => {
		const { container } = render(
			<Markdown
				source={
					"| Name | \\[n\\] |\n|---|---|\n| square | \\[a^2\\] |\n| cube | \\[a^3\\] |\n\nAfter"
				}
			/>,
		);
		const rows = within(screen.getByRole("table")).getAllByRole("row");
		expect(rows).toHaveLength(3);
		expect(rows.map((row) => row.querySelectorAll(".katex").length)).toEqual([
			1, 1, 1,
		]);
		expect(rows[2]).toHaveTextContent("cube");
		expect(container).not.toHaveTextContent("$$");
	});

	it("does not turn \\( inside a code block of a list item into math", () => {
		const { container } = render(
			<Markdown source={"- ```js\n  f(\\(x\\))\n  ```\n\nThen \\(y\\)"} />,
		);
		expect(container.querySelector("pre code")).toHaveTextContent("f(\\(x\\))");
		expect(container.querySelectorAll(".katex")).toHaveLength(1);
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

describe("Markdown HTML tags", () => {
	it("turns <br> in paragraphs and table cells into line breaks", () => {
		const { container } = render(
			<Markdown
				source={[
					"a<br>b<br/>c<br />d<BR>e",
					"",
					"| Name |",
					"| ---- |",
					"| x<br>y<br/>z<br />w |",
				].join("\n")}
			/>,
		);
		const paragraph = container.querySelector("p");
		expect(paragraph?.querySelectorAll("br")).toHaveLength(4);
		expect(paragraph).toHaveTextContent("a b c d e", {
			normalizeWhitespace: true,
		});
		expect(paragraph?.textContent).not.toContain("<");
		const cell = screen.getByRole("cell");
		expect(cell.querySelectorAll("br")).toHaveLength(3);
		expect(cell.textContent).not.toContain("<");
	});

	it("turns paired <strong> tags into strong elements", () => {
		const { container } = render(<Markdown source="a <strong>b</strong> c" />);
		const strong = container.querySelector("strong");
		expect(strong).toHaveTextContent("b");
		expect(strong?.textContent).toBe("b");
		expect(container.querySelector("p")?.textContent).toBe("a b c");
	});

	it("shows other HTML and unpaired or nested <strong> tags as text", () => {
		const { container } = render(
			<Markdown
				source={[
					"open <strong>never closed",
					"",
					"</strong>stray close",
					"",
					"<strong>a<strong>nested</strong>b</strong>",
					"",
					'<em>em</em> <script>alert(1)</script> <strong class="x">attr</strong>',
				].join("\n")}
			/>,
		);
		expect(container.querySelector("strong")).toBeNull();
		expect(container.querySelector("em")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(
			[...container.querySelectorAll("p")].map((p) => p.textContent),
		).toEqual([
			"open <strong>never closed",
			"</strong>stray close",
			"<strong>a<strong>nested</strong>b</strong>",
			'<em>em</em> <script>alert(1)</script> <strong class="x">attr</strong>',
		]);
	});

	it("does not pair <strong> tags across parents", () => {
		const { container } = render(
			<Markdown source="*a <strong>b* c</strong>" />,
		);
		expect(container.querySelector("strong")).toBeNull();
		expect(container.querySelector("p")?.textContent).toBe(
			"a <strong>b c</strong>",
		);
	});

	it("keeps tags in inline code and code blocks as text", () => {
		const { container } = render(
			<Markdown
				source={
					"`a<br>b <strong>c</strong>`\n\n```\nx<br>y <strong>z</strong>\n```"
				}
			/>,
		);
		expect(container.querySelector("br")).toBeNull();
		expect(container.querySelector("strong")).toBeNull();
		expect(screen.getByText("a<br>b <strong>c</strong>").tagName).toBe("CODE");
		expect(container.querySelector("pre code")).toHaveTextContent(
			"x<br>y <strong>z</strong>",
		);
	});

	it("leaves math and block splitting alone", () => {
		const source = "a <strong>\\(x\\)</strong><br>b\n\n$$\ny\n$$";
		expect(splitBlocks(source)).toEqual([
			"a <strong>$$x$$</strong><br>b",
			"$$\ny\n$$",
		]);
		const { container } = render(<Markdown source={source} />);
		expect(container.querySelector("strong .katex")).not.toBeNull();
		expect(container.querySelector("p br")).not.toBeNull();
	});
});

describe("images", () => {
	it("shows images as links with their alt text", () => {
		const { container } = render(
			<Markdown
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
		// Marked as an image for the eye only, not with text.
		expect(cat).toHaveClass("image-link");
		expect(cat).toHaveTextContent(/^A cat$/);
		// Without alt text the link is labelled with the URL.
		expect(
			screen.getByRole("link", { name: "https://example.com/dog.png" }),
		).toHaveAttribute("href", "https://example.com/dog.png");
		// An image inside a link becomes the link's text.
		expect(screen.getByRole("link", { name: "Badge" })).toHaveAttribute(
			"href",
			"https://example.com/project",
		);
		// It leads to a page, so it is not marked as an image.
		expect(container.querySelectorAll(".image-link")).toHaveLength(3);
		expect(container.querySelectorAll("a a")).toHaveLength(0);
		// Unsafe URLs are dropped as for any link.
		expect(screen.getByText("bad").getAttribute("href") ?? "").not.toContain(
			"javascript",
		);
	});

	const IMAGE = '![A cat](https://example.com/cat.png "Title")';
	const LINKED = `[${IMAGE}](https://example.com/project)`;

	function textNode(container: Element, text: string): Node {
		const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.nodeValue?.includes(text)) return node;
		}
		throw new Error(`no text node with ${text}`);
	}

	// The quote of a selection from after `start` to after `end`.
	function quoteBetween(source: string, start: string, end: string) {
		const { container } = render(<Markdown source={source} sourcePositions />);
		expect(container.querySelector("img")).toBeNull();
		const range = document.createRange();
		const from = textNode(container, start);
		range.setStart(from, (from.nodeValue ?? "").indexOf(start) + start.length);
		const to = textNode(container, end);
		range.setEnd(to, (to.nodeValue ?? "").indexOf(end) + end.length);
		return quoteOfRange(range)?.quote;
	}

	it("quotes an image whole in a selection over it", () => {
		const source = `Look at ${IMAGE} now.`;
		expect(quoteBetween(source, "Look", " now")).toBe(`at ${IMAGE} now`);
		// With an end inside its text.
		expect(quoteBetween(source, "Look", "A c")).toBe(`at ${IMAGE}`);
		expect(quoteBetween(source, "A c", " now")).toBe(`${IMAGE} now`);
		expect(quoteBetween(source, "A", "A ca")).toBe(IMAGE);
	});

	it("quotes an image inside a link whole", () => {
		const source = `Look at ${LINKED} now.`;
		expect(quoteBetween(source, "Look", " now")).toBe(`at ${LINKED} now`);
		// The selection is in the image, not in the rest of the link.
		expect(quoteBetween(source, "A", "A ca")).toBe(IMAGE);
	});

	it("marks images whole without opening the mark from their link", async () => {
		const user = userEvent.setup();
		const onOpenMark = vi.fn();
		const source = `Look at ${IMAGE} and ${LINKED} now.`;
		const start = source.indexOf("at");
		const { container } = render(
			<Markdown
				source={source}
				sourcePositions
				marks={[
					{ start, end: source.indexOf(" now"), id: "a", label: "Aside" },
				]}
				onOpenMark={onOpenMark}
			/>,
		);
		const [mark, ...others] = container.querySelectorAll("mark");
		expect(others).toHaveLength(0);
		expect(mark).toHaveTextContent("at A cat and A cat");
		const [image] = screen.getAllByRole("link", { name: "A cat" });
		if (image === undefined) throw new Error("no link");
		await user.click(image);
		expect(onOpenMark).not.toHaveBeenCalled();
		await user.click(textNode(container, "at ").parentElement ?? container);
		expect(onOpenMark).toHaveBeenCalledWith("a");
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
