import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStored, writeStored } from "./storage.ts";

describe("stored values", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
		sessionStorage.clear();
	});

	it("keeps the values of the two storages apart", () => {
		writeStored("local", "k", "a");
		expect(readStored("local", "k")).toBe("a");
		expect(readStored("session", "k")).toBeUndefined();
		writeStored("session", "k", "b");
		expect(localStorage.getItem("k")).toBe("a");
		expect(sessionStorage.getItem("k")).toBe("b");
	});

	it("removes the value on undefined but keeps an empty one", () => {
		writeStored("local", "k", "");
		expect(readStored("local", "k")).toBe("");
		writeStored("local", "k", undefined);
		expect(readStored("local", "k")).toBeUndefined();
		expect(localStorage.length).toBe(0);
	});

	it("does not throw when the storage methods throw", () => {
		for (const method of ["getItem", "setItem", "removeItem"] as const) {
			vi.spyOn(Storage.prototype, method).mockImplementation(() => {
				throw new DOMException("Quota exceeded", "QuotaExceededError");
			});
		}
		for (const area of ["local", "session"] as const) {
			expect(() => writeStored(area, "k", "a")).not.toThrow();
			expect(() => writeStored(area, "k", undefined)).not.toThrow();
			expect(readStored(area, "k")).toBeUndefined();
		}
	});

	it("does not throw when the storages cannot be accessed", () => {
		for (const name of ["localStorage", "sessionStorage"] as const) {
			vi.spyOn(window, name, "get").mockImplementation(() => {
				throw new DOMException("Denied", "SecurityError");
			});
		}
		for (const area of ["local", "session"] as const) {
			expect(() => writeStored(area, "k", "a")).not.toThrow();
			expect(readStored(area, "k")).toBeUndefined();
		}
	});
});
