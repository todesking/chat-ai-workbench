import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "./fs-util.ts";

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-fs-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
	it("creates a new file without leaving temporary files", () => {
		const path = join(tmp, "a.json");
		writeFileAtomic(path, "hello");
		expect(readFileSync(path, "utf8")).toBe("hello");
		expect(readdirSync(tmp)).toEqual(["a.json"]);
	});

	it("replaces the file by rename instead of rewriting it in place", () => {
		const path = join(tmp, "a.json");
		writeFileSync(path, "old");
		const before = statSync(path).ino;
		writeFileAtomic(path, "new");
		expect(readFileSync(path, "utf8")).toBe("new");
		expect(statSync(path).ino).not.toBe(before);
		expect(readdirSync(tmp)).toEqual(["a.json"]);
	});

	it("applies the requested mode exactly", () => {
		const path = join(tmp, "s.json");
		writeFileAtomic(path, "{}", { mode: 0o600 });
		expect(statSync(path).mode & 0o777).toBe(0o600);
		chmodSync(path, 0o644);
		writeFileAtomic(path, "{}", { mode: 0o600 });
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("preserves the mode of an existing file", () => {
		const path = join(tmp, "a.json");
		writeFileSync(path, "old");
		chmodSync(path, 0o640);
		writeFileAtomic(path, "new");
		expect(statSync(path).mode & 0o777).toBe(0o640);
	});

	it("writes through symlinks", () => {
		mkdirSync(join(tmp, "real"));
		const real = join(tmp, "real", "config.json");
		const link = join(tmp, "config.json");
		writeFileSync(real, "old");
		symlinkSync(real, link);
		writeFileAtomic(link, "new");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(real, "utf8")).toBe("new");
		expect(readdirSync(join(tmp, "real"))).toEqual(["config.json"]);
	});

	it("leaves the target untouched and cleans up when the rename fails", () => {
		const path = join(tmp, "dir");
		mkdirSync(path);
		writeFileSync(join(path, "inner"), "keep");
		expect(() => writeFileAtomic(path, "new")).toThrow();
		expect(readFileSync(join(path, "inner"), "utf8")).toBe("keep");
		expect(readdirSync(tmp)).toEqual(["dir"]);
	});
});
