import type { SourcePart } from "@caw/core/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";

const S = "\ue200";
const E = "\ue201";
const D = "\ue202";

function cite(...fields: string[]): string {
	return `${S}${["cite", ...fields].join(D)}${E}`;
}

const sources = new Map<string, SourcePart>([
	[
		"turn0search0",
		{
			type: "source",
			sourceId: "turn0search0",
			url: "https://www.rust-lang.org/learn",
			title: "Learn Rust",
			snippet: "Get started with Rust",
			attribution: "Rust",
			publishedAt: Date.UTC(2024, 0, 15),
		},
	],
	[
		"turn0search1",
		{
			type: "source",
			sourceId: "turn0search1",
			url: "https://doc.rust-lang.org/book/",
			title: "The Book",
		},
	],
	["block5", { type: "source", sourceId: "block5", title: "Notes" }],
]);

function chips() {
	return screen.queryAllByRole("button", { name: /^Citation: / });
}

describe("citations", () => {
	it("turns a cite marker into a chip showing its sources", async () => {
		const user = userEvent.setup();
		const { container } = render(
			<Markdown
				source={`Rust is fast. ${cite("turn0search0", "turn0search1", "L8-L13")}`}
				sources={sources}
			/>,
		);
		const chip = screen.getByRole("button", {
			name: "Citation: Rust +1 (L8-L13)",
		});
		expect(chip).toHaveTextContent("Rust +1L8-L13");
		expect(container.textContent).not.toMatch(/[\ue200-\ue202]/);
		await user.click(chip);
		const list = await screen.findByRole("list", { name: "Sources" });
		const link = within(list).getByRole("link", { name: "Learn Rust" });
		expect(link).toHaveAttribute("href", "https://www.rust-lang.org/learn");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
		expect(
			within(list).getByText("https://www.rust-lang.org/learn"),
		).toBeInTheDocument();
		expect(within(list).getByText("Get started with Rust")).toBeInTheDocument();
		expect(
			within(list).getByRole("link", { name: "The Book" }),
		).toHaveAttribute("href", "https://doc.rust-lang.org/book/");
		expect(list.querySelector("time")).toHaveAttribute(
			"datetime",
			"2024-01-15T00:00:00.000Z",
		);
	});

	it("names a source by its host or title without an attribution", () => {
		render(
			<Markdown
				source={`A ${cite("turn0search1")} B ${cite("block5")}`}
				sources={sources}
			/>,
		);
		expect(chips().map((chip) => chip.textContent)).toEqual([
			"doc.rust-lang.org",
			"Notes",
		]);
	});

	it("shows the ids of sources that are not in the message", async () => {
		const user = userEvent.setup();
		render(
			<Markdown source={`Claim ${cite("turn9search9")}`} sources={sources} />,
		);
		const chip = screen.getByRole("button", { name: "Citation: turn9search9" });
		await user.click(chip);
		expect(await screen.findByText(/Source not found/)).toHaveTextContent(
			"Source not found: turn9search9",
		);
	});

	it("leaves markers in code alone and drops other families", () => {
		const marker = cite("turn0search0");
		const { container } = render(
			<Markdown
				source={`Inline \`${marker}\` and ${S}entity${D}x${E}text\n\n\`\`\`\n${marker}\n\`\`\``}
				sources={sources}
			/>,
		);
		expect(chips()).toEqual([]);
		expect(container.querySelector("p code")?.textContent).toBe(marker);
		expect(container.querySelector("p")?.textContent).toBe(
			`Inline ${marker} and text`,
		);
	});

	it("leaves invalid markers as text", () => {
		const { container } = render(
			<Markdown source={`Open ${S}cite${D}a b${E}`} sources={sources} />,
		);
		expect(chips()).toEqual([]);
		expect(container.textContent).toBe(`Open ${S}cite${D}a b${E}`);
	});

	it("hides a marker still being written while streaming", () => {
		const { container, rerender } = render(
			<Markdown source={`Fast. ${S}cite${D}turn0`} streaming />,
		);
		expect(container.textContent).toBe("Fast.");
		rerender(<Markdown source={`Fast. ${S}cite${D}turn0`} />);
		expect(container.textContent).toBe(`Fast. ${S}cite${D}turn0`);
	});

	it("ties the chip to the marker's range as one leaf", () => {
		const marker = cite("turn0search0");
		const source = `Te\\*xt ${marker} after.`;
		const { container } = render(
			<Markdown source={source} sources={sources} sourcePositions />,
		);
		const chip = container.querySelector("[data-citation]");
		expect(chip).toHaveAttribute("data-source-leaf", "atomic");
		expect(chip).toHaveAttribute(
			"data-source-start",
			String(source.indexOf(marker)),
		);
		expect(chip).toHaveAttribute(
			"data-source-end",
			String(source.indexOf(marker) + marker.length),
		);
		const leaves = [...container.querySelectorAll("[data-source-leaf=text]")];
		expect(
			leaves.map((leaf) => [
				leaf.textContent,
				leaf.getAttribute("data-source-start"),
				leaf.getAttribute("data-source-end"),
			]),
		).toEqual([
			["Te*xt ", "0", "7"],
			[" after.", String(7 + marker.length), String(source.length)],
		]);
	});
});
