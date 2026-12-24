// @vitest-environment node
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
		expect(
			findCycle({
				...ALLOWED,
				"features/tools": ["features/chat"],
			}),
		).toEqual([
			"features/chat",
			"features/generations",
			"features/tools",
			"features/chat",
		]);
	});

	it("names only layers it has", () => {
		const unknown = Object.values(ALLOWED)
			.flat()
			.filter((name) => ALLOWED[name] === undefined);
		expect(unknown).toEqual([]);
	});
});

describe("checkSource", () => {
	it("allows the layers below, the same layer and packages", () => {
		expect(
			check(
				"features/chat/aside/a.tsx",
				'import { useState } from "react";',
				'import { b } from "../b.ts";',
				'import { c } from "./c.ts";',
				'import { d } from "../../tools/d.ts";',
				'import { e } from "../../../components/common/e.tsx";',
				'import { f } from "../../../lib/f.ts";',
			),
		).toEqual([]);
		expect(check("app/main.tsx", 'import "../index.css";')).toEqual([]);
	});

	it.each([
		["features/tools/a.ts", "../chat/b.ts", "features/chat"],
		["features/search/a.ts", "../projects/b.ts", "features/projects"],
		["features/chat/a.ts", "../../app/router.tsx", "app"],
		["components/common/a.tsx", "../../features/chat/b.tsx", "features/chat"],
		["components/ui/a.tsx", "../../api/client.ts", "api"],
		["api/a.ts", "../components/ui/button.tsx", "components/ui"],
		["lib/a.ts", "../api/client.ts", "api"],
		["lib/a.ts", "#/api/client.ts", "api"],
		["lib/a.ts", "../../vite.config.ts", ".."],
		["app/a.ts", "../hooks/b.ts", "hooks"],
	])("does not let %s import %s", (file, path, target) => {
		const layer = file.slice(0, file.lastIndexOf("/"));
		expect(check(file, `import { x } from "${path}";`)).toEqual([
			[1, `${layer} must not import ${target}`],
		]);
	});

	it("reads every form of import", () => {
		const message = "lib must not import api";
		expect(
			check(
				"lib/a.ts",
				'import type { A } from "../api/a.ts";',
				'export { b } from "../api/b.ts";',
				'export type * from "../api/c.ts";',
				'import "../api/d.ts";',
				'const e = () => import("../api/e.ts");',
				'type F = import("../api/f.ts").F;',
				"const g = import(",
				"	/* @vite-ignore */",
				'	"../api/g.ts"',
				");",
			),
		).toEqual([1, 2, 3, 4, 5, 6, 9].map((line) => [line, message]));
	});

	it("reads an import of several lines, and gives the line of its path", () => {
		expect(
			check(
				"lib/a.ts",
				"import {",
				"	a, // doesn't matter; ignored",
				"	type B,",
				'} from "../api/a.ts";',
			),
		).toEqual([[4, "lib must not import api"]]);
	});

	it("ignores comments and other strings", () => {
		expect(
			check(
				"lib/a.ts",
				'// import("../api/a.ts")',
				"/**",
				' * import { a } from "../api/a.ts";',
				" */",
				'const path = "../api/a.ts";',
			),
		).toEqual([]);
	});

	it("does not check the tests, but keeps other code from importing them", () => {
		const source = 'import { mockApi } from "../../test-utils.tsx";';
		expect(check("features/tools/a.test.tsx", source)).toEqual([]);
		expect(check("features/tools/tool-test-utils.ts", source)).toEqual([]);
		expect(check("test-utils.tsx", 'import "./app/router.tsx";')).toEqual([]);
		expect(check("features/tools/a.tsx", source)).toEqual([
			[1, "features/tools must not import tests"],
		]);
		expect(
			check("features/tools/a.tsx", 'import "./tool-test-utils.ts";'),
		).toEqual([[1, "features/tools must not import tests"]]);
	});
});

describe("check-imports CLI", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "check-imports-"));
		write("index.css", "");
		write("test-setup.ts", 'import "./app/main.tsx";\n');
		write("app/main.tsx", 'import "../lib/a.ts";\n');
		write("lib/a.ts", "export const a = 1;\n");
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
		write("lib/b.ts", '\nimport "../app/main.tsx";\n');
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("lib/b.ts:2: lib must not import app\n");
		expect(result.stderr).toContain("1 violation(s)");
	});

	it.each([
		["hooks/a.ts", "hooks"],
		["features/new/a.ts", "features/new"],
		["components/a.tsx", "components/a.tsx"],
		["a.ts", "a.ts"],
	])("fails on %s, which is in no known layer", (file, layer) => {
		write(file, "export const x = 1;\n");
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			`${layer}: not in the table of layers in scripts/check-imports.ts\n`,
		);
	});
});
