import { citeMarker } from "@caw/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OutputView } from "./output-view.tsx";

function renderOutput(value: unknown) {
	render(<OutputView label="Output" value={value} />);
	return within(screen.getByRole("region", { name: "Output" }));
}

const cells = (row: HTMLElement) =>
	within(row)
		.getAllByRole("cell")
		.map((cell) => cell.textContent);

describe("OutputView", () => {
	it("shows an object as a table of names and values", () => {
		const output = renderOutput({ finalUrl: "none", status: 200, title: null });
		expect(
			output.getAllByRole("rowheader").map((name) => name.textContent),
		).toEqual(["finalUrl", "status", "title"]);
		expect(output.getAllByRole("cell").map((c) => c.textContent)).toEqual([
			"none",
			"200",
			"null",
		]);
	});

	it("shows objects as a row each, leaving out what they do not have", () => {
		const output = renderOutput([{ name: "a.md", offset: 0 }, { name: "" }]);
		expect(
			output.getAllByRole("columnheader").map((name) => name.textContent),
		).toEqual(["name", "offset"]);
		expect(output.getAllByRole("row").slice(1).map(cells)).toEqual([
			["a.md", "0"],
			['""', ""],
		]);
	});

	it("shows single values as a list, in the cell of their name", () => {
		const output = renderOutput({ related: ["a", "b"] });
		const list = within(output.getByRole("cell")).getByRole("list");
		expect(
			within(list)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["a", "b"]);
	});

	it("shows only the mixed part as JSON", () => {
		const output = renderOutput({ query: "a", mixed: [1, { b: 2 }] });
		expect(output.getByRole("row", { name: "query a" })).toBeInTheDocument();
		const code = output.getByRole("row", { name: /^mixed/ });
		expect(code.querySelector("pre")?.textContent).toBe(
			JSON.stringify([1, { b: 2 }], null, 2),
		);
	});

	it("links to web pages in a new tab, wherever the URL is", () => {
		const urls = [1, 2, 3].map((n) => `https://example.com/${n}`);
		const output = renderOutput({
			url: urls[0],
			list: [urls[1]],
			rows: [{ url: urls[2] }],
		});
		const links = output.getAllByRole("link");
		expect(links.map((link) => link.getAttribute("href"))).toEqual(urls);
		for (const link of links) {
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noreferrer");
		}
	});

	it("does not link to anything else", () => {
		const texts = [
			"javascript:alert(1)",
			"data:text/html,hi",
			"file:///etc/passwd",
			"See https://example.com/",
			"[a](https://example.com/)",
		];
		const output = renderOutput(texts);
		expect(
			output.getAllByRole("listitem").map((item) => item.textContent),
		).toEqual(texts);
		expect(output.queryByRole("link")).toBeNull();
	});

	it("shows HTML and Markdown as they are written", () => {
		const text = '<img src="x" onerror="alert(1)">\n<b>bold</b> **strong**';
		const output = renderOutput({ [text]: text });
		expect(output.getByRole("rowheader").textContent).toBe(text);
		const cell = output.getByRole("cell");
		expect(cell.textContent).toBe(text);
		expect(cell.querySelector("img, b, strong")).toBeNull();
	});

	it("shows the IDs of the sources in place of citation markers", () => {
		const output = renderOutput({
			results: [0, 1].map((n) => ({
				name: `${n}.md`,
				citationMarker: citeMarker([`turn0file${n}`]),
			})),
		});
		const [, results] = output.getAllByRole("table");
		if (results === undefined) throw new Error("No table of results");
		const table = within(results);
		expect(table.getAllByRole("row").slice(1).map(cells)).toEqual([
			["0.md", "turn0file0"],
			["1.md", "turn0file1"],
		]);
	});

	it("shows a text that is the whole output", () => {
		renderOutput("(result left out)");
		expect(screen.getByRole("region").textContent).toBe("(result left out)");
		expect(screen.queryByRole("table")).toBeNull();
	});
});
