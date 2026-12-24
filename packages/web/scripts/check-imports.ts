import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Violation = { file: string; line?: number; message: string };

const BASE = ["components/ui", "api", "lib"];
const SHARED = ["components/common", "components/markdown", ...BASE];

// The features each feature may import. Keep it free of cycles.
const FEATURES: Record<string, readonly string[]> = {
	chat: ["generations", "settings", "tools"],
	conversations: ["chat", "projects"],
	generations: ["tools"],
	projects: ["chat"],
	search: ["chat"],
	settings: [],
	tools: [],
	trash: [],
};

const feature = (name: string) => `features/${name}`;

// What each layer may import besides itself. Every file of `src` belongs to one
// of these layers or is a test.
export const ALLOWED: Record<string, readonly string[]> = {
	app: ["index.css", ...Object.keys(FEATURES).map(feature), ...SHARED],
	...Object.fromEntries(
		Object.entries(FEATURES).map(([name, features]) => [
			feature(name),
			[...features.map(feature), ...SHARED],
		]),
	),
	"components/common": BASE,
	"components/markdown": BASE,
	"components/ui": ["lib"],
	api: ["lib"],
	lib: [],
	"index.css": [],
};

const TESTS = "tests";
// Tests, the helpers directly in `src`, and those directly in a feature.
const TEST_FILE =
	/\.test\.tsx?$|^test-[^/]+$|^features\/[^/]+\/[^/]+-test-utils\.tsx?$/;
const SOURCE_FILE = /\.tsx?$/;
// Looks only at what is right before the path, so that no form of the import
// clause can hide it. `#/` is the alias of `src` in package.json.
const IMPORT =
	/\b(?:from|import)(?:\s|\(|\/\*.*?\*\/)*(["'`])((?:\.{1,2}|#)\/[^"'`]*)\1/g;
const COMMENT_LINE = /^\s*(?:\/\/|\*)/;

function layerOf(path: string): string {
	if (TEST_FILE.test(path)) return TESTS;
	const [first = "", second] = path.split("/");
	const grouped = first === "features" || first === "components";
	return grouped && second !== undefined ? `${first}/${second}` : first;
}

// `file` is the path from `src`, with slashes.
export function checkSource(file: string, source: string): Violation[] {
	const layer = layerOf(file);
	const allowed = ALLOWED[layer];
	if (allowed === undefined) return [];
	const violations: Violation[] = [];
	for (const match of source.matchAll(IMPORT)) {
		const path = match[2] ?? "";
		const lineStart = source.lastIndexOf("\n", match.index) + 1;
		if (COMMENT_LINE.test(source.slice(lineStart))) continue;
		const target = layerOf(
			path.startsWith("#/")
				? posix.normalize(path.slice(2))
				: posix.join(posix.dirname(file), path),
		);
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
