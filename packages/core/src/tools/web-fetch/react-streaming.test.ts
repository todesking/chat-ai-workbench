import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { revealStreamedContent } from "./react-streaming.ts";

function reveal(body: string): string {
	const dom = new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`);
	try {
		revealStreamedContent(dom.window.document);
		return dom.window.document.body.innerHTML;
	} finally {
		dom.window.close();
	}
}

describe("revealStreamedContent", () => {
	it("replaces the fallback and marks the boundary completed", () => {
		expect(
			reveal(
				'<div><!--$?--><template id="B:0"></template><p>Loading</p><!--$--><i>nested</i><!--/$--><p>more</p><!--/$--><p>after</p></div><div hidden="" id="S:0"><p>A</p><p>B</p></div>',
			),
		).toBe("<div><!--$--><p>A</p><p>B</p><!--/$--><p>after</p></div>");
	});

	it("removes up to the end of the parent when the end comment is missing", () => {
		expect(
			reveal(
				'<div><!--$?--><template id="B:1"></template><p>Loading</p></div><div hidden="" id="S:1"><p>A</p></div>',
			),
		).toBe("<div><!--$--><p>A</p></div>");
	});

	it("replaces a placeholder without a boundary", () => {
		expect(
			reveal(
				'<div><p>x</p><template id="P:2"></template><p>y</p></div><div hidden="" id="S:2"><p>A</p></div>',
			),
		).toBe("<div><p>x</p><p>A</p><p>y</p></div>");
	});

	it("leaves segments without a marker and client-rendered boundaries alone", () => {
		const body =
			'<div><!--$!--><template id="B:4"></template><p>Fallback</p><!--/$--></div><div hidden="" id="S:3"><p>A</p></div>';
		expect(reveal(body)).toBe(body);
	});
});
