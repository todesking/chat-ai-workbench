import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";
import { quoteOfRange } from "./source-selection.ts";

function textNode(container: Element, includes: string, nth = 0): Text {
	const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
	let found = 0;
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node instanceof Text && node.data.includes(includes)) {
			if (found === nth) return node;
			found += 1;
		}
	}
	throw new Error(`no text node with ${includes}`);
}

// A range from `from` in the text node containing it to `to` in the text node
// containing that (searched by the text before the `|` marker).
function select(
	container: Element,
	[startText, startAt]: [string, string],
	[endText, endAt]: [string, string],
): Range {
	const startNode = textNode(container, startText);
	const endNode = textNode(container, endText);
	const range = document.createRange();
	range.setStart(startNode, startNode.data.indexOf(startAt));
	range.setEnd(endNode, endNode.data.indexOf(endAt) + endAt.length);
	return range;
}

function quote(source: string, choose: (container: Element) => Range) {
	const { container } = render(<Markdown source={source} sourcePositions />);
	return quoteOfRange(choose(container))?.quote;
}

describe("quoteOfRange", () => {
	it("quotes part of a text node", () => {
		expect(
			quote("Hello brave new world.", (c) =>
				select(c, ["Hello", "brave"], ["Hello", "new"]),
			),
		).toBe("brave new");
	});

	it("keeps the emphasis markers of a selection across emphasis", () => {
		expect(
			quote("Some **bold** text here.", (c) =>
				select(c, ["Some", "me"], [" text", " te"]),
			),
		).toBe("me **bold** te");
	});

	it("includes math and inline code whole from inside them", () => {
		const source = "First $$x^2 + y$$ then `some code` last.";
		// KaTeX renders the TeX as an annotation and as HTML.
		expect(
			quote(source, (c) => select(c, ["First", "st"], ["x^2 + y", "x"])),
		).toBe("st $$x^2 + y$$");
		expect(
			quote(source, (c) => select(c, ["some code", "code"], [" last", " la"])),
		).toBe("`some code` la");
	});

	it("quotes part of the code within one code block without fences", () => {
		const source = "Intro\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAfter";
		expect(
			quote(source, (c) => select(c, ["const a", "a = 1"], ["const a", "b ="])),
		).toBe("a = 1;\nconst b =");
	});

	it("quotes code blocks with their fences when a selection reaches out", () => {
		const source = "Intro text\n\n```ts\nconst a = 1;\n```\n\nAfter text";
		expect(
			quote(source, (c) => select(c, ["Intro", "text"], ["const a", "a"])),
		).toBe("text\n\n```ts\nconst a = 1;\n```");
		expect(
			quote(source, (c) => select(c, ["const a", "1"], ["After", "After"])),
		).toBe("```ts\nconst a = 1;\n```\n\nAfter");
	});

	it("takes text nodes with escapes whole", () => {
		expect(
			quote("Before\n\nThe a \\* b star.", (c) =>
				select(c, ["a * b", "* b"], ["a * b", "b"]),
			),
		).toBe("The a \\* b star.");
	});

	it("quotes \\(...\\) math as written", () => {
		expect(
			quote("See \\(x\\) and \\(y\\) now.", (c) =>
				select(c, ["See", "See"], [" now", " now"]),
			),
		).toBe("See \\(x\\) and \\(y\\) now");
		expect(
			quote("Let \\( h \\) be the height.", (c) =>
				select(c, ["Let", "et"], [" be", " be"]),
			),
		).toBe("et \\( h \\) be");
		expect(
			quote("Let \\( h \\) be.", (c) => select(c, ["h", "h"], ["h", "h"])),
		).toBe("\\( h \\)");
	});

	it("quotes \\[...\\] math as written", () => {
		const source = "Intro\n\nso \\[\n  a^2 + b^2\n\\]  holds here.";
		expect(
			quote(source, (c) => select(c, ["so", "so"], ["holds", "holds"])),
		).toBe("so \\[\n  a^2 + b^2\n\\]  holds");
		expect(
			quote(source, (c) => select(c, ["a^2 + b^2", "a"], ["holds", "ho"])),
		).toBe("\\[\n  a^2 + b^2\n\\]  ho");
	});

	it("quotes text after rewritten math at its place in the source", () => {
		const source =
			"Take \\[x\\] then \\(y\\) and the rest of it.\n\nNext \\(z\\) paragraph here.";
		expect(
			quote(source, (c) => select(c, [" and the", "the"], [" and the", "of"])),
		).toBe("the rest of");
		expect(
			quote(source, (c) =>
				select(c, [" paragraph", "ara"], [" paragraph", "he"]),
			),
		).toBe("aragraph he");
		expect(
			quote(source, (c) => select(c, ["Next", "xt"], [" paragraph", "par"])),
		).toBe("xt \\(z\\) par");
	});

	it("keeps $$ math and \\( in code as written", () => {
		expect(
			quote("A $$x$$ and `\\(y\\)` b \\(z\\) c.", (c) =>
				select(c, ["A", "A"], [" c", " c"]),
			),
		).toBe("A $$x$$ and `\\(y\\)` b \\(z\\) c");
		expect(
			quote("\\(a\\)\n\n```\n\\(b\\)\nmore\n```", (c) =>
				select(c, ["\\(b\\)", "(b"], ["\\(b\\)", "mo"]),
			),
		).toBe("(b\\)\nmo");
	});

	it("resolves points between elements to the nearest text", () => {
		expect(
			quote("One para.\n\n- item one\n- item two\n\nLast.", (c) => {
				const range = document.createRange();
				const list = c.querySelector("ul");
				if (list === null) throw new Error("no list");
				range.setStart(list, 0);
				range.setEnd(list, list.childNodes.length);
				return range;
			}),
		).toBe("item one\n- item two");
		expect(
			quote("One para.\n\nTwo para.", (c) => {
				const [first, second] = c.querySelectorAll("p");
				if (first === undefined || second === undefined) throw new Error();
				const range = document.createRange();
				range.setStart(first, 0);
				range.setEnd(second, 0);
				return range;
			}),
		).toBe("One para.");
	});

	it("quotes across text split by marks as written", () => {
		const source = "Intro\n\nHello **brave** new world.\n\nThe a \\* b star.";
		const mark = (quote: string, id: string) => {
			const start = source.indexOf(quote);
			return { start, end: start + quote.length, id, label: id };
		};
		const marked = (choose: (container: Element) => Range) => {
			const { container } = render(
				<Markdown
					source={source}
					sourcePositions
					marks={[
						mark("llo **brave** ne", "a"),
						mark("w world", "b"),
						mark("b star", "c"),
					]}
				/>,
			);
			expect(container.querySelectorAll("mark")).toHaveLength(3);
			// The selections below start and end in parts of split text.
			expect(
				[...container.querySelectorAll("[data-source-leaf='text']")].map(
					(leaf) => leaf.textContent,
				),
			).toEqual([
				"Intro",
				"He",
				"llo ",
				"brave",
				" ne",
				"w world",
				".",
				"The a * b star.",
			]);
			return quoteOfRange(choose(container))?.quote;
		};
		expect(marked((c) => select(c, ["He", "e"], [" ne", " n"]))).toBe(
			"ello **brave** n",
		);
		expect(marked((c) => select(c, ["llo", "lo"], ["w world", "wor"]))).toBe(
			"lo **brave** new wor",
		);
		expect(marked((c) => select(c, [" ne", "ne"], ["w world", "w"]))).toBe(
			"new",
		);
		expect(marked((c) => select(c, ["w world", "orld"], ["star", "b"]))).toBe(
			"orld.\n\nThe a \\* b star.",
		);
		expect(marked((c) => select(c, ["Intro", "tro"], ["He", "He"]))).toBe(
			"tro\n\nHe",
		);
	});

	it("quotes <strong> and <br> tags as written", () => {
		const source = "Some <strong>bold words</strong> and<br>more text.";
		expect(
			quote(source, (c) => select(c, ["bold", "old"], ["bold", "wor"])),
		).toBe("old wor");
		expect(
			quote(source, (c) => select(c, ["bold", "words"], [" and", "an"])),
		).toBe("words</strong> an");
		expect(
			quote(source, (c) => select(c, ["Some", "me"], ["more", "more"])),
		).toBe("me <strong>bold words</strong> and<br>more");
	});

	it("quotes nothing outside a rendering with positions", () => {
		const { container } = render(
			<div>
				<Markdown source="With positions" sourcePositions />
				<Markdown source="Without positions" />
			</div>,
		);
		const within = select(
			container,
			["Without", "Without"],
			["Without", "positions"],
		);
		expect(quoteOfRange(within)).toBeNull();
		const across = select(
			container,
			["With positions", "With"],
			["Without", "Without"],
		);
		expect(quoteOfRange(across)).toBeNull();
	});
});
