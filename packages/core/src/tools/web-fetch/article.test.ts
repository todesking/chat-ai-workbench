import { describe, expect, it } from "vitest";
import { extractArticle } from "./article.ts";

const URL = "https://example.com/post/1";

const PARAGRAPH =
	"This sentence belongs to the streamed post body. It is long enough for Readability to keep it, with commas, clauses, and plenty of ordinary words.";

const SIDEBAR_ITEM =
	"Sign up now to see what is happening, follow accounts you like, and join the conversation with millions of people, today and every day.";

function page(body: string): string {
	return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Example Post</title></head>
<body>
${body}
</body>
</html>`;
}

function extract(html: string): string {
	const article = extractArticle(html, URL);
	expect(article).toBeDefined();
	return article?.markdown ?? "";
}

describe("extractArticle with React streaming SSR", () => {
	it("moves a completed Suspense boundary's content into place", () => {
		const html = page(`<main>
<h1>Conversation</h1>
<!--$?--><template id="B:0"></template><div aria-label="Loading post">Loading placeholder text</div><!--/$-->
</main>
<div data-testid="sidebarColumn" class="sidebar">
<p>${SIDEBAR_ITEM}</p>
<p>${SIDEBAR_ITEM}</p>
<p>${SIDEBAR_ITEM}</p>
<p>${SIDEBAR_ITEM}</p>
<p>${SIDEBAR_ITEM}</p>
</div>
<div hidden id="S:0"><article><p>Streamed post: ${PARAGRAPH}</p><p>${PARAGRAPH}</p><p>${PARAGRAPH}</p><p>${PARAGRAPH}</p></article></div>
<script>$RC("B:0","S:0")</script>`);
		const markdown = extract(html);
		expect(markdown).toContain("Streamed post:");
		expect(markdown).not.toContain("Loading placeholder text");
	});

	it("removes nested boundaries in the fallback up to the outer end", () => {
		const html = page(`<article>
<h1>Example Post</h1>
<p>Opening: ${PARAGRAPH}</p>
<!--$?--><template id="B:0"></template><p>Outer fallback one</p><!--$--><p>Nested fallback</p><!--/$--><p>Outer fallback two</p><!--/$-->
<p>Closing: ${PARAGRAPH}</p>
</article>
<div hidden id="S:0"><p>Streamed: ${PARAGRAPH}</p></div>
<script>$RC("B:0","S:0")</script>`);
		const markdown = extract(html);
		expect(markdown).not.toContain("Outer fallback one");
		expect(markdown).not.toContain("Nested fallback");
		expect(markdown).not.toContain("Outer fallback two");
		const opening = markdown.indexOf("Opening:");
		const streamed = markdown.indexOf("Streamed:");
		const closing = markdown.indexOf("Closing:");
		expect(opening).toBeGreaterThanOrEqual(0);
		expect(streamed).toBeGreaterThan(opening);
		expect(closing).toBeGreaterThan(streamed);
	});

	it("replaces a template#P:n placeholder with its segment", () => {
		const html = page(`<article>
<h1>Example Post</h1>
<p>Opening: ${PARAGRAPH}</p>
<template id="P:0"></template>
<p>Closing: ${PARAGRAPH}</p>
</article>
<div hidden id="S:0"><p>Streamed: ${PARAGRAPH}</p></div>
<script>$RS("S:0","P:0")</script>`);
		const markdown = extract(html);
		const opening = markdown.indexOf("Opening:");
		const streamed = markdown.indexOf("Streamed:");
		const closing = markdown.indexOf("Closing:");
		expect(opening).toBeGreaterThanOrEqual(0);
		expect(streamed).toBeGreaterThan(opening);
		expect(closing).toBeGreaterThan(streamed);
	});

	it("leaves a segment without a matching marker hidden", () => {
		const html = page(`<article>
<h1>Example Post</h1>
<p>Opening: ${PARAGRAPH}</p>
<p>Closing: ${PARAGRAPH}</p>
</article>
<div hidden id="S:3"><p>Orphan segment: ${PARAGRAPH}</p></div>`);
		const markdown = extract(html);
		expect(markdown).toContain("Opening:");
		expect(markdown).not.toContain("Orphan segment");
	});
});
