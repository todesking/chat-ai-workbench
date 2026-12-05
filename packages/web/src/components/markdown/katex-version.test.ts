import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

function katexVersion(from: NodeJS.Require): string {
	let dir = dirname(from.resolve("katex"));
	while (!existsSync(join(dir, "package.json"))) {
		dir = dirname(dir);
	}
	return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
}

describe("katex", () => {
	it("loads CSS of the version rehype-katex renders with", () => {
		const web = createRequire(import.meta.url);
		const rehypeKatex = createRequire(web.resolve("rehype-katex"));
		expect(katexVersion(web)).toBe(katexVersion(rehypeKatex));
	});
});
