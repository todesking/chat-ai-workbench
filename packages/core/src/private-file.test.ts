import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrivateFile } from "./private-file.ts";

let tmp: string;
let path: string;
let warnings: string[];
let file: PrivateFile;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-private-"));
	path = join(tmp, "private.json");
	warnings = [];
	file = new PrivateFile(path, {
		warn: (message) => warnings.push(message),
	});
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("PrivateFile", () => {
	it("reads a missing file as undefined", () => {
		expect(file.read()).toBeUndefined();
		expect(warnings).toEqual([]);
	});

	it("writes JSON with mode 600", () => {
		writeFileSync(path, "old");
		chmodSync(path, 0o644);
		file.write({ a: "1" });
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readFileSync(path, "utf8")).toBe('{\n  "a": "1"\n}\n');
		expect(file.read()).toBe('{\n  "a": "1"\n}\n');
		expect(warnings).toEqual([]);
	});

	it("accepts permissions stricter than 600", () => {
		writeFileSync(path, "{}");
		chmodSync(path, 0o400);
		expect(file.read()).toBe("{}");
		expect(warnings).toEqual([]);
	});

	it("warns once per loose mode, and again after it was fixed", () => {
		const warning = (mode: string) =>
			`${path} has permissions ${mode}; expected 600 or stricter`;
		writeFileSync(path, "{}");
		chmodSync(path, 0o644);
		file.read();
		file.read();
		expect(warnings).toEqual([warning("644")]);
		chmodSync(path, 0o640);
		file.read();
		expect(warnings).toEqual([warning("644"), warning("640")]);
		chmodSync(path, 0o600);
		file.read();
		chmodSync(path, 0o640);
		file.read();
		expect(warnings).toEqual([warning("644"), warning("640"), warning("640")]);
	});
});
