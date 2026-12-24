import { afterEach, describe, expect, it, vi } from "vitest";
import {
	asideDraftKey,
	conversationDraftKey,
	HOME_DRAFT_KEY,
	projectDraftKey,
	readDraft,
	writeDraft,
} from "./composer-draft.ts";

describe("composer drafts", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		sessionStorage.clear();
	});

	it("gives each composer its own key", () => {
		const keys = [
			HOME_DRAFT_KEY,
			projectDraftKey("c1"),
			projectDraftKey("c2"),
			conversationDraftKey("c1"),
			conversationDraftKey("c2"),
			asideDraftKey("c1", "m1"),
			asideDraftKey("c1", "m2"),
			asideDraftKey("c2", "m1"),
		];
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("saves, reads and removes a draft on empty text", () => {
		const key = conversationDraftKey("c1");
		expect(readDraft(key)).toBeUndefined();
		writeDraft(key, "Hello\nworld");
		expect(readDraft(key)).toBe("Hello\nworld");
		expect(sessionStorage.getItem(key)).toBe("Hello\nworld");
		writeDraft(key, "");
		expect(readDraft(key)).toBeUndefined();
		expect(sessionStorage.length).toBe(0);
	});

	it("keeps whitespace-only text as it is", () => {
		writeDraft(HOME_DRAFT_KEY, "  ");
		expect(readDraft(HOME_DRAFT_KEY)).toBe("  ");
	});

	it("does not throw when the storage methods throw", () => {
		const error = new DOMException("Quota exceeded", "QuotaExceededError");
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw error;
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw error;
		});
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
			throw error;
		});
		expect(() => writeDraft(HOME_DRAFT_KEY, "Hello")).not.toThrow();
		expect(() => writeDraft(HOME_DRAFT_KEY, "")).not.toThrow();
		expect(readDraft(HOME_DRAFT_KEY)).toBeUndefined();
	});

	it("does not throw when sessionStorage cannot be accessed", () => {
		vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
			throw new DOMException("Denied", "SecurityError");
		});
		expect(() => writeDraft(HOME_DRAFT_KEY, "Hello")).not.toThrow();
		expect(readDraft(HOME_DRAFT_KEY)).toBeUndefined();
	});
});
