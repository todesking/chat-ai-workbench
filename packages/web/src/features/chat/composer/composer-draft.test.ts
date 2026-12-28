import type { FilePart } from "@caw/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	asideDraftKey,
	conversationDraftKey,
	HOME_DRAFT_KEY,
	projectDraftKey,
	readDraft,
	removeDraft,
	updateDraft,
} from "./composer-draft.ts";

const file: FilePart = {
	type: "file",
	blobHash: "a".repeat(64),
	mediaType: "image/png",
	filename: "a.png",
};
const settings = { model: "m2", params: { temperature: null } };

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

	it("changes a part of a draft and leaves the others", () => {
		const key = conversationDraftKey("c1");
		expect(readDraft(key)).toBeUndefined();
		updateDraft(key, { text: "Hello\nworld" });
		expect(readDraft(key)).toEqual({
			text: "Hello\nworld",
			files: [],
			settings: {},
		});
		updateDraft(key, { files: [file] });
		updateDraft(key, { settings });
		expect(readDraft(key)).toEqual({
			text: "Hello\nworld",
			files: [file],
			settings,
		});
		expect(readDraft(conversationDraftKey("c2"))).toBeUndefined();
	});

	it("is removed once all its parts are empty", () => {
		updateDraft(HOME_DRAFT_KEY, { text: "  ", files: [file], settings });
		updateDraft(HOME_DRAFT_KEY, { files: [] });
		updateDraft(HOME_DRAFT_KEY, { settings: {} });
		expect(readDraft(HOME_DRAFT_KEY)?.text).toBe("  ");
		updateDraft(HOME_DRAFT_KEY, { text: "" });
		expect(sessionStorage.length).toBe(0);
	});

	it("can be removed whole", () => {
		updateDraft(HOME_DRAFT_KEY, { text: "a", files: [file], settings });
		removeDraft(HOME_DRAFT_KEY);
		expect(sessionStorage.length).toBe(0);
	});

	describe("of the text alone, as saved before", () => {
		it.each(["Hello", '{"text":"typed"}', "[1"])("reads %j", (text) => {
			sessionStorage.setItem("caw:composer-draft:aside:c1:m1", text);
			expect(readDraft(asideDraftKey("c1", "m1"))).toEqual({
				text,
				files: [],
				settings: {},
			});
		});

		it("is replaced on a change and removed with the draft", () => {
			sessionStorage.setItem("caw:composer-draft:home", "Hello");
			updateDraft(HOME_DRAFT_KEY, { files: [file] });
			expect(readDraft(HOME_DRAFT_KEY)).toEqual({
				text: "Hello",
				files: [file],
				settings: {},
			});
			expect(sessionStorage.getItem("caw:composer-draft:home")).toBeNull();
			sessionStorage.setItem("caw:composer-draft:home", "Hello");
			removeDraft(HOME_DRAFT_KEY);
			expect(sessionStorage.length).toBe(0);
		});
	});

	it.each(["", "Hello", '{"text":"cut', "null", "[]", '"text"', "1"])(
		"takes %j for no draft",
		(stored) => {
			sessionStorage.setItem(HOME_DRAFT_KEY, stored);
			expect(readDraft(HOME_DRAFT_KEY)).toBeUndefined();
			updateDraft(HOME_DRAFT_KEY, { text: "New" });
			expect(readDraft(HOME_DRAFT_KEY)?.text).toBe("New");
		},
	);

	it("leaves out the parts of another shape", () => {
		const stored = (value: unknown) => {
			sessionStorage.setItem(HOME_DRAFT_KEY, JSON.stringify(value));
			return readDraft(HOME_DRAFT_KEY);
		};
		expect(stored({ text: 1, files: {}, settings: [] })).toEqual({
			text: "",
			files: [],
			settings: {},
		});
		expect(
			stored({
				text: "Hello",
				files: [
					{ ...file, blobHash: "../../elsewhere" },
					file,
					{ ...file, type: "image" },
					null,
				],
				settings: "none",
			}),
		).toEqual({ text: "Hello", files: [file], settings: {} });
	});

	it("does not throw when sessionStorage cannot be used", () => {
		const denied = () => {
			throw new DOMException("Denied", "SecurityError");
		};
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(denied);
		expect(() => updateDraft(HOME_DRAFT_KEY, { text: "Hello" })).not.toThrow();
		expect(() => removeDraft(HOME_DRAFT_KEY)).not.toThrow();
		expect(readDraft(HOME_DRAFT_KEY)).toBeUndefined();
	});

	it("does not throw when sessionStorage cannot be accessed", () => {
		vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
			throw new DOMException("Denied", "SecurityError");
		});
		expect(() => updateDraft(HOME_DRAFT_KEY, { text: "Hello" })).not.toThrow();
		expect(readDraft(HOME_DRAFT_KEY)).toBeUndefined();
	});
});
