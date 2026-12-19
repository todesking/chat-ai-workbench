import { describe, expect, it } from "vitest";
import { isOpenFence } from "./code-fences.ts";

describe("isOpenFence", () => {
	it("tells fenced blocks waiting for their closing fence", () => {
		expect(isOpenFence("```mermaid")).toBe(true);
		expect(isOpenFence("```mermaid\ngraph TD")).toBe(true);
		expect(isOpenFence("```mermaid\ngraph TD\n")).toBe(true);
		expect(isOpenFence("````mermaid\ngraph TD\n```")).toBe(true);
		expect(isOpenFence("~~~mermaid\ngraph TD\n```")).toBe(true);
	});

	it("tells closed fenced blocks", () => {
		expect(isOpenFence("```mermaid\ngraph TD\n```")).toBe(false);
		expect(isOpenFence("```\n```")).toBe(false);
		expect(isOpenFence("~~~mermaid\ngraph TD\n~~~~ ")).toBe(false);
		expect(isOpenFence("```mermaid\n> graph TD\n> ```")).toBe(false);
		expect(isOpenFence("```mermaid\n   graph TD\n   ```")).toBe(false);
	});

	it("takes indented code blocks as closed", () => {
		expect(isOpenFence("    graph TD")).toBe(false);
	});
});
