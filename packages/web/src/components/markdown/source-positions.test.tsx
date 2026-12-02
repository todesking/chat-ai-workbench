import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown, splitBlockRanges } from "./markdown.tsx";

const SOURCE = `Intro with **bold** and [a link](https://example.com).

Inline $$x^2$$ and \`code\` here.

$$
\\frac{a}{b}
$$

\`\`\`ts
const a = 1;
\`\`\`

- one
- *two*

| A | B |
| - | - |
| 1 | 2 |
`;

function sourceOf(element: Element | null): string {
	if (element === null) throw new Error("no element");
	const start = Number(element.getAttribute("data-source-start"));
	const end = Number(element.getAttribute("data-source-end"));
	return SOURCE.slice(start, end);
}

function one(container: Element, selector: string): Element {
	const element = container.querySelector(selector);
	if (element === null) throw new Error(`not found: ${selector}`);
	return element;
}

describe("Markdown source positions", () => {
	it("ties each element to its source across blocks", () => {
		const { container } = render(<Markdown source={SOURCE} sourcePositions />);
		expect(splitBlockRanges(SOURCE).length).toBeGreaterThan(2);

		expect(sourceOf(one(container, "p"))).toBe(
			"Intro with **bold** and [a link](https://example.com).",
		);
		expect(sourceOf(one(container, "strong"))).toBe("**bold**");
		expect(sourceOf(one(container, "a"))).toBe("[a link](https://example.com)");

		// From the second block on, the block's offset is added.
		const second = container.querySelectorAll("p")[1] ?? null;
		expect(sourceOf(second)).toBe("Inline $$x^2$$ and `code` here.");
		const inlineMath = one(container, "span[data-source-leaf='atomic']");
		expect(inlineMath.querySelector(".katex")).not.toBeNull();
		expect(sourceOf(inlineMath)).toBe("$$x^2$$");
		const code = one(container, "code[data-source-leaf='atomic']");
		expect(code).toHaveTextContent("code");
		expect(sourceOf(code)).toBe("`code`");

		const displayMath = one(container, "div[data-source-leaf='atomic']");
		expect(displayMath.querySelector(".katex-display")).not.toBeNull();
		expect(sourceOf(displayMath)).toBe("$$\n\\frac{a}{b}\n$$");

		const codeBlock = one(container, "[data-source-leaf='code']");
		expect(codeBlock.querySelector("pre code")).toHaveTextContent(
			"const a = 1;",
		);
		expect(sourceOf(codeBlock)).toBe("```ts\nconst a = 1;\n```");
		const body = Number(codeBlock.getAttribute("data-source-body"));
		expect(SOURCE.slice(body, body + "const a = 1;".length)).toBe(
			"const a = 1;",
		);

		expect(sourceOf(one(container, "ul"))).toBe("- one\n- *two*");
		expect(sourceOf(one(container, "li"))).toBe("- one");
		expect(sourceOf(one(container, "em"))).toBe("*two*");
		expect(sourceOf(one(container, "table"))).toBe(
			"| A | B |\n| - | - |\n| 1 | 2 |",
		);
		expect(sourceOf(one(container, "td span"))).toBe("1");
	});

	it("wraps each text node in a span with its range", () => {
		const { container } = render(<Markdown source={SOURCE} sourcePositions />);
		const spans = [
			...container.querySelectorAll("span[data-source-leaf='text']"),
		];
		expect(spans.length).toBeGreaterThan(0);
		for (const span of spans) {
			expect(span.childNodes).toHaveLength(1);
			expect(sourceOf(span)).toBe(span.textContent);
		}
		expect(container.firstElementChild).toHaveAttribute("data-source-root");
	});

	it("maps \\( and \\[ math to the source as given", () => {
		const source =
			"Text\n\nInline \\( x \\) here.\n\nwhere \\[\na^2\n\\]   and *after* it\n\n```\n\\(code\\)\n```\n\nEnd \\(y\\).";
		const slice = (element: Element | null) => {
			if (element === null) throw new Error("no element");
			const start = Number(element.getAttribute("data-source-start"));
			const end = Number(element.getAttribute("data-source-end"));
			return source.slice(start, end);
		};
		const { container } = render(<Markdown source={source} sourcePositions />);
		const paragraphs = container.querySelectorAll("p");
		expect(slice(paragraphs[1] ?? null)).toBe("Inline \\( x \\) here.");
		const [inline, last] = container.querySelectorAll(
			"span[data-source-leaf='atomic']",
		);
		expect(slice(inline ?? null)).toBe("\\( x \\)");
		expect(slice(last ?? null)).toBe("\\(y\\)");
		expect(slice(one(container, "div[data-source-leaf='atomic']"))).toBe(
			"\\[\na^2\n\\]",
		);
		expect(slice(paragraphs[2] ?? null)).toBe("where ");
		expect(slice(one(container, "em"))).toBe("*after*");
		expect(slice(paragraphs[3] ?? null)).toBe("and *after* it");
		for (const span of container.querySelectorAll(
			"span[data-source-leaf='text']",
		)) {
			expect(slice(span)).toBe(span.textContent);
		}

		const codeBlock = one(container, "[data-source-leaf='code']");
		expect(slice(codeBlock)).toBe("```\n\\(code\\)\n```");
		const body = Number(codeBlock.getAttribute("data-source-body"));
		expect(source.slice(body, body + 9)).toBe("\\(code\\)\n");
		expect(slice(paragraphs[4] ?? null)).toBe("End \\(y\\).");
	});

	it("splits blocks at their offsets in the source as given", () => {
		const source = "A \\(x\\)\n\nwhere \\[y\\] holds\n\nB \\(z\\)";
		const blocks = splitBlockRanges(source);
		expect(blocks.map((block) => block.source)).toEqual([
			"A $$x$$",
			"where ",
			"$$\ny\n$$",
			"holds",
			"B $$z$$",
		]);
		expect(blocks.map((block) => block.offset)).toEqual([0, 9, 15, 21, 28]);
		expect(blocks[2]?.edits).toEqual([{ start: 0, end: 5, text: "$$\ny\n$$" }]);
	});

	it("quotes a code block whose code is not its source text whole", () => {
		const { container } = render(
			<Markdown
				source={"- item\n\n  ```js\n  a\n  b\n  ```\n"}
				sourcePositions
			/>,
		);
		expect(container.querySelector("[data-source-leaf='code']")).toBeNull();
		const wrapper = one(container, "div[data-source-leaf='atomic']");
		expect(wrapper.querySelector("pre code")).toHaveTextContent("a b");
	});

	it("adds nothing without the option", () => {
		const { container } = render(<Markdown source={SOURCE} />);
		expect(container.querySelector("[data-source-start]")).toBeNull();
		expect(container.querySelector("[data-source-root]")).toBeNull();
	});
});
