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
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileAtomic } from "./fs-util.ts";

vi.mock("node:fs", { spy: true });

const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-fs-"));
});

afterEach(() => {
	vi.resetAllMocks();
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

	it("writes the whole data even when a single write is short", () => {
		const path = join(tmp, "a.json");
		vi.mocked(writeSync).mockImplementation((fd, data) =>
			actualFs.writeSync(fd, String(data).slice(0, 2)),
		);
		writeFileAtomic(path, "hello world");
		expect(readFileSync(path, "utf8")).toBe("hello world");
	});

	it("leaves the target untouched and cleans up when the write fails", () => {
		const path = join(tmp, "a.json");
		writeFileSync(path, "old");
		const fail = () => {
			throw new Error("ENOSPC");
		};
		vi.mocked(writeSync).mockImplementation(fail);
		vi.mocked(writeFileSync).mockImplementation(fail);
		expect(() => writeFileAtomic(path, "new")).toThrow("ENOSPC");
		expect(readFileSync(path, "utf8")).toBe("old");
		expect(readdirSync(tmp)).toEqual(["a.json"]);
	});
});
