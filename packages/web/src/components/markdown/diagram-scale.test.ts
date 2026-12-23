import { afterEach, describe, expect, it } from "vitest";
import { limitShrinking } from "./diagram-scale.ts";

function minWidthOf(style: string, content: string): string {
	document.body.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" style="${style}">${content}</svg>`;
	const svg = document.querySelector("svg");
	if (svg === null) throw new Error("no svg");
	limitShrinking(svg);
	return svg.style.minWidth;
}

const text = (px: number) => `<text style="font-size: ${px}px">Label</text>`;

describe("limitShrinking", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("stops shrinking where the smallest text is 11px", () => {
		expect(minWidthOf("max-width: 1400px", text(28) + text(14))).toBe("1100px");
	});

	it("keeps a diagram with smaller text at its natural width", () => {
		expect(minWidthOf("max-width: 1200px", text(18) + text(10))).toBe("1200px");
	});

	it("ignores text that is not drawn", () => {
		expect(
			minWidthOf(
				"max-width: 1400px",
				`<title style="font-size: 5px">Title</title><style>text { fill: red }</style><text style="font-size: 6px"> </text>${text(14)}`,
			),
		).toBe("1100px");
	});

	it("leaves diagrams without text or without a natural width alone", () => {
		expect(minWidthOf("max-width: 1400px", "<path d='M0 0' />")).toBe("");
		expect(minWidthOf("", text(14))).toBe("");
	});
});
