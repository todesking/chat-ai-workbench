import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Violation = { file: string; line?: number; message: string };

const BASE = "base";
const TESTS = "test files";

// What each directory of `src`, and each file with a layer of its own, may
// import besides itself. The other files directly in `src` are `base`. Keep it
// free of cycles.
const MODULES: Record<string, readonly string[]> = {
	[BASE]: [],
	db: [BASE],
	attachments: ["db", BASE],
	projects: ["db", BASE],
	"settings-resolution.ts": ["db", BASE],
	tools: ["projects", "db", BASE],
	llm: ["tools", BASE],
	chatgpt: [BASE],
	config: ["chatgpt", "llm", BASE],
	context: ["db", "llm", "tools", BASE],
	generation: [
		"config",
		"context",
		"db",
		"llm",
		"projects",
		"tools",
		"settings-resolution.ts",
		BASE,
	],
	"conversation-import.ts": ["db", "generation", BASE],
	operations: ["conversation-import.ts", "db", "generation", "projects", BASE],
	// Declarations of untyped packages, used with `/// <reference path>`.
	types: [],
};

export const ALLOWED: Record<string, readonly string[]> = {
	...MODULES,
	"index.ts": Object.keys(MODULES),
	"testing.ts": [...Object.keys(MODULES), TESTS],
};

const TEST_FILE =
	/\.test\.ts$|(?:^|\/)(?:test-helpers|(?:[^/]+-)?fixtures)\.ts$/;
const SOURCE_FILE = /\.ts$/;
// Looks only at what is right before the path, so that no form of the import
// clause can hide it.
const IMPORT =
	/\b(?:from|import)(?:\s|\(|\/\*.*?\*\/)*(["'`])(\.{1,2}\/[^"'`]*)\1/g;
const COMMENT_LINE = /^\s*(?:\/\/|\*)/;

function layerOf(path: string): string {
	if (TEST_FILE.test(path)) return TESTS;
	const [first = "", second] = path.split("/");
	if (second !== undefined || ALLOWED[first] !== undefined) return first;
	return SOURCE_FILE.test(first) ? BASE : first;
}

// `file` is the path from `src`, with slashes.
export function checkSource(file: string, source: string): Violation[] {
	const layer = layerOf(file);
	const allowed = ALLOWED[layer];
	if (allowed === undefined) return [];
	const violations: Violation[] = [];
	for (const match of source.matchAll(IMPORT)) {
		const lineStart = source.lastIndexOf("\n", match.index) + 1;
		if (COMMENT_LINE.test(source.slice(lineStart))) continue;
		const target = layerOf(posix.join(posix.dirname(file), match[2] ?? ""));
		if (target === layer || allowed.includes(target)) continue;
		violations.push({
			file,
			line: source.slice(0, match.index + match[0].length).split("\n").length,
			message: `${layer} must not import ${target}`,
		});
	}
	return violations;
}

export function checkImports(root: string): Violation[] {
	const files = readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && !entry.name.startsWith("."))
		.map((entry) => relative(root, join(entry.parentPath, entry.name)))
		.map((file) => file.split(sep).join("/"))
		.sort();
	const unknown = [...new Set(files.map(layerOf))].filter(
		(layer) => layer !== TESTS && ALLOWED[layer] === undefined,
	);
	return [
		...unknown.map((layer) => ({
			file: layer,
			message: "not in the table of layers in scripts/check-imports.ts",
		})),
		...files
			.filter((file) => SOURCE_FILE.test(file))
			.flatMap((file) =>
				checkSource(file, readFileSync(join(root, file), "utf8")),
			),
	].map((v) => ({ ...v, file: relative(process.cwd(), join(root, v.file)) }));
}

export function formatViolation({ file, line, message }: Violation): string {
	return `${line === undefined ? file : `${file}:${line}`}: ${message}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const violations = checkImports(process.argv[2] ?? "src");
	for (const v of violations) console.error(formatViolation(v));
	if (violations.length > 0) {
		console.error(`check:imports: ${violations.length} violation(s)`);
		process.exit(1);
	}
}
