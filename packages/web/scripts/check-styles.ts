import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Violation = {
	file: string;
	line: number;
	column: number;
	rule: "arbitrary-value" | "raw-element";
	text: string;
};

const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.test\.(ts|tsx)$/;
const STRING_LITERAL =
	/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// Applied to whitespace-free tokens. Matches arbitrary values, modifiers and
// variants (`p-[13px]`, `text-sm/[17px]`, `@[600px]:p-2`, `data-[state=open]:x`,
// `[&_[data-slot]]:p-2`), arbitrary properties (`[mask-type:alpha]`) and CSS
// variable shorthands (`p-(--gap)`, `bg-(color:--x)`, `bg-primary/(--alpha)`),
// but not bracketed prose such as `[0]`.
const ARBITRARY_CLASS =
	/[-:!/@]\[|^!?\[.*\]:|^!?\[[a-z-]+:.*\]|[-:/@]\((?:[a-z-]+:)?--[\w-]+\)/;
const RAW_ELEMENT = /<(button|input|textarea|select)(?=[\s/>])/g;

function isInUiDir(file: string): boolean {
	return file.split(sep).join("/").includes("components/ui/");
}

function listSourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules") files.push(...listSourceFiles(path));
		} else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
			files.push(path);
		}
	}
	return files;
}

function position(
	source: string,
	index: number,
): { line: number; column: number } {
	const before = source.slice(0, index);
	const line = before.split("\n").length;
	return { line, column: index - before.lastIndexOf("\n") };
}

export function checkSource(file: string, source: string): Violation[] {
	if (isInUiDir(file)) return [];
	const violations: Violation[] = [];
	for (const literal of source.matchAll(STRING_LITERAL)) {
		const body = literal[0].slice(1, -1);
		for (const token of body.matchAll(/\S+/g)) {
			if (!ARBITRARY_CLASS.test(token[0])) continue;
			violations.push({
				file,
				...position(source, literal.index + 1 + token.index),
				rule: "arbitrary-value",
				text: token[0],
			});
		}
	}
	if (file.endsWith(".tsx")) {
		for (const match of source.matchAll(RAW_ELEMENT)) {
			violations.push({
				file,
				...position(source, match.index),
				rule: "raw-element",
				text: match[0],
			});
		}
	}
	return violations.sort((a, b) => a.line - b.line || a.column - b.column);
}

export function checkStyles(root: string): Violation[] {
	return listSourceFiles(root).flatMap((file) =>
		checkSource(relative(process.cwd(), file), readFileSync(file, "utf8")),
	);
}

const MESSAGES: Record<Violation["rule"], string> = {
	"arbitrary-value":
		"arbitrary value class; use a design token (or add one in src/index.css)",
	"raw-element": "raw form element; use the component from src/components/ui",
};

export function formatViolation(v: Violation): string {
	return `${v.file}:${v.line}:${v.column}: ${MESSAGES[v.rule]}: ${v.text}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const roots = process.argv.slice(2);
	const violations = (roots.length > 0 ? roots : ["src"]).flatMap(checkStyles);
	for (const v of violations) console.error(formatViolation(v));
	if (violations.length > 0) {
		console.error(`check:styles: ${violations.length} violation(s)`);
		process.exit(1);
	}
}
