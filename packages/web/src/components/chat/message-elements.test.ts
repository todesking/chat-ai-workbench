import { describe, expect, it } from "vitest";
import { findMessageArticle, messageArticles } from "./message-elements.ts";

function message(id: string): HTMLElement {
	const article = document.createElement("article");
	article.dataset.messageId = id;
	return article;
}

describe("message elements", () => {
	it("finds the messages within the root only", () => {
		const root = document.createElement("div");
		const [a, b] = [message("a"), message("b")];
		root.append(a, document.createElement("article"), b);
		expect(messageArticles(root)).toEqual([a, b]);
		expect(findMessageArticle(root, "b")).toBe(b);
		expect(findMessageArticle(root, "c")).toBeUndefined();
		expect(findMessageArticle(document, "b")).toBeUndefined();
	});

	it("accepts an ID with characters special in selectors", () => {
		const root = document.createElement("div");
		const quoted = message('"] \\');
		root.append(quoted);
		expect(findMessageArticle(root, '"] \\')).toBe(quoted);
		expect(findMessageArticle(root, '"')).toBeUndefined();
	});
});
