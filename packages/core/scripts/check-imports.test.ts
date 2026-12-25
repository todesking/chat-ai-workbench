import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALLOWED, checkSource } from "./check-imports.ts";

const SCRIPT = join(import.meta.dirname, "check-imports.ts");

function check(file: string, ...lines: string[]) {
	return checkSource(file, lines.join("\n")).map((v) => [v.line, v.message]);
}

function findCycle(
	table: Record<string, readonly string[]>,
): string[] | undefined {
	const done = new Set<string>();
	function visit(name: string, path: string[]): string[] | undefined {
		if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
		if (done.has(name)) return undefined;
		for (const next of table[name] ?? []) {
			const cycle = visit(next, [...path, name]);
			if (cycle) return cycle;
		}
		done.add(name);
		return undefined;
	}
	for (const name of Object.keys(table)) {
		const cycle = visit(name, []);
		if (cycle) return cycle;
	}
	return undefined;
}

describe("the table of layers", () => {
	it("has no cycle", () => {
		expect(findCycle(ALLOWED)).toBeUndefined();
	});

	it("would be found to have one", () => {
		expect(findCycle({ ...ALLOWED, tools: ["llm"] })).toEqual([
			"tools",
			"llm",
			"tools",
		]);
	});

	it("names only layers it has", () => {
		const unknown = Object.values(ALLOWED)
			.flat()
			.filter((name) => name !== "test files" && ALLOWED[name] === undefined);
		expect(unknown).toEqual([]);
	});
});

describe("checkSource", () => {
	it("allows the layers below, the same layer and packages", () => {
		expect(
			check(
				"tools/web-fetch/a.ts",
				'import * as z from "zod";',
				'import { b } from "../b.ts";',
				'import { c } from "./c.ts";',
				'import { d } from "../../projects/d.ts";',
				'import { e } from "../../pdf.ts";',
			),
		).toEqual([]);
		expect(
			check(
				"generation/a.ts",
				'import { b } from "../settings-resolution.ts";',
				'import { c } from "../config/providers.ts";',
			),
		).toEqual([]);
		expect(check("uuid.ts", 'import { a } from "./logger.ts";')).toEqual([]);
		expect(
			check("index.ts", 'export { a } from "./conversation-import.ts";'),
		).toEqual([]);
	});

	it.each([
		["tools/a.ts", "tools", "../llm/types.ts", "llm"],
		["tools/web-fetch/a.ts", "tools", "../../llm/types.ts", "llm"],
		["llm/drivers/a.ts", "llm", "../../db/schema.ts", "db"],
		["db/a.ts", "db", "../settings-resolution.ts", "settings-resolution.ts"],
		["settings-resolution.ts", "settings-resolution.ts", "./llm/a.ts", "llm"],
		["generation/a.ts", "generation", "../index.ts", "index.ts"],
		["pdf.ts", "base", "./db/schema.ts", "db"],
		["pdf.ts", "base", "./testing.ts", "testing.ts"],
		["llm/a.ts", "llm", "../unknown/a.ts", "unknown"],
		["llm/a.ts", "llm", "../../drizzle.config.ts", ".."],
		["llm/a.ts", "llm", "../db", "db"],
	])("does not let %s (%s) import %s", (file, layer, path, target) => {
		expect(check(file, `import { x } from "${path}";`)).toEqual([
			[1, `${layer} must not import ${target}`],
		]);
	});

	it("reads every form of import", () => {
		const message = "db must not import llm";
		expect(
			check(
				"db/a.ts",
				'import type { A } from "../llm/a.ts";',
				'export { b } from "../llm/b.ts";',
				'export type * from "../llm/c.ts";',
				'import "../llm/d.ts";',
				'const e = () => import("../llm/e.ts");',
				'type F = import("../llm/f.ts").F;',
				"const g = import(",
				'	"../llm/g.ts"',
				");",
			),
		).toEqual([1, 2, 3, 4, 5, 6, 8].map((line) => [line, message]));
	});

	it("reads an import of several lines, and gives the line of its path", () => {
		expect(
			check(
				"db/a.ts",
				"import {",
				"	a, // doesn't matter; ignored",
				"	type B,",
				'} from "../llm/a.ts";',
			),
		).toEqual([[4, "db must not import llm"]]);
	});

	it("ignores comments and other strings", () => {
		expect(
			check(
				"db/a.ts",
				'// import("../llm/a.ts")',
				"/**",
				' * import { a } from "../llm/a.ts";',
				" */",
				'const path = "../llm/a.ts";',
				'const url = new URL("../llm/a.ts", import.meta.url);',
			),
		).toEqual([]);
	});

	it.each([
		"db/a.test.ts",
		"db/test-helpers.ts",
		"tools/web-fetch/fixtures.ts",
	])("does not check %s, but lets only testing.ts import it", (file) => {
		expect(check(file, 'import "../llm/a.ts";')).toEqual([]);
		const source = `import "./${file}";`;
		expect(check("testing.ts", source)).toEqual([]);
		expect(check("index.ts", source)).toEqual([
			[1, "index.ts must not import test files"],
		]);
		const name = file.slice(file.lastIndexOf("/") + 1);
		const layer = file.slice(0, file.indexOf("/"));
		const sibling = `${file.slice(0, file.lastIndexOf("/"))}/a.ts`;
		expect(check(sibling, `import "./${name}";`)).toEqual([
			[1, `${layer} must not import test files`],
		]);
	});
});

describe("check-imports CLI", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "check-imports-"));
		write("index.ts", 'export { a } from "./llm/a.ts";\n');
		write("llm/a.ts", 'export { a } from "../uuid.ts";\n');
		write("llm/a.test.ts", 'import "../db/a.ts";\n');
		write("uuid.ts", "export const a = 1;\n");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function write(file: string, source: string) {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(join(dir, file), source);
	}

	function run(): { status: number | null; stderr: string } {
		return spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
	}

	it("passes a clean tree", () => {
		expect(run()).toMatchObject({ status: 0, stderr: "" });
	});

	it("fails on a forbidden import", () => {
		write("llm/b.ts", '\nimport "../db/a.ts";\n');
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("llm/b.ts:2: llm must not import db\n");
		expect(result.stderr).toContain("1 violation(s)");
	});

	it.each([
		["search/a.ts", "search"],
		["search/deep/a.ts", "search"],
		["data.json", "data.json"],
	])("fails on %s, which is in no known layer", (file, layer) => {
		write(file, "\n");
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			`${layer}: not in the table of layers in scripts/check-imports.ts\n`,
		);
	});
});
