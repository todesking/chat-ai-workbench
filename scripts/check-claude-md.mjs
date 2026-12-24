// Fails when a CLAUDE.md is too large. They are loaded into the context of
// every session (the packages' once a file there is touched).
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT_LIMIT = 10_000;
const PACKAGE_LIMIT = 12_000;

const root = join(import.meta.dirname, "..");
const files = [
	["CLAUDE.md", ROOT_LIMIT],
	...readdirSync(join(root, "packages")).map((name) => [
		`packages/${name}/CLAUDE.md`,
		PACKAGE_LIMIT,
	]),
];

for (const [file, limit] of files) {
	const path = join(root, file);
	if (!existsSync(path)) continue;
	const { size } = statSync(path);
	if (size <= limit) continue;
	console.error(
		`${file} is ${size} bytes (limit ${limit}). Remove what the code, its comments or the tests already tell.`,
	);
	process.exitCode = 1;
}
