import { afterEach, describe, expect, it, vi } from "vitest";
import {
	countLabel,
	formatDateTime,
	formatShortTimestamp,
	formatTimestamp,
	prettyJson,
} from "./format.ts";

describe("prettyJson", () => {
	it("indents values and JSON text and keeps other text", () => {
		expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
		expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
		expect(prettyJson("not json")).toBe("not json");
	});
});

describe("countLabel", () => {
	it("uses the plural except for one", () => {
		expect(countLabel(1, "aside")).toBe("1 aside");
		expect(countLabel(2, "aside")).toBe("2 asides");
		expect(countLabel(0, "question")).toBe("0 questions");
	});
});

describe("formatShortTimestamp", () => {
	const at = new Date(2026, 11, 31, 21, 5, 48).getTime();
	const day = 86_400_000;

	it("gives the time without seconds and year, also after New Year", () => {
		const text = formatShortTimestamp(at, at + 2 * day);
		expect(text).toMatch(/31/);
		expect(text).toMatch(/05/);
		expect(text).not.toMatch(/48|2026/);
	});

	it("gives the date with its year when it is long ago", () => {
		const text = formatShortTimestamp(at, at + 200 * day);
		expect(text).toMatch(/2026/);
		expect(text).toMatch(/31/);
		expect(text).not.toMatch(/05/);
	});
});

describe("the time in every language", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	// Formats as in an environment of the language.
	function setLanguage(language: string) {
		const format = Date.prototype.toLocaleString;
		vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (
			this: Date,
			locales?: Intl.LocalesArgument,
			options?: Intl.DateTimeFormatOptions,
		) {
			return format.call(this, locales ?? language, options);
		});
	}

	it.each([
		{ language: "en-US", hour: 0, minute: 5, time: "00:05" },
		{ language: "en-US", hour: 9, minute: 5, time: "09:05" },
		{ language: "en-US", hour: 14, minute: 43, time: "14:43" },
		{ language: "ja-JP", hour: 0, minute: 5, time: "00:05" },
		{ language: "ja-JP", hour: 9, minute: 5, time: "09:05" },
		{ language: "ja-JP", hour: 14, minute: 43, time: "14:43" },
	])(
		"has 24 hours in two digits: $time in $language",
		({ language, hour, minute, time }) => {
			setLanguage(language);
			const at = new Date(2026, 11, 28, hour, minute, 25).getTime();
			const [day, year] =
				language === "en-US"
					? ["Dec 28", "Dec 28, 2026"]
					: ["12月28日", "2026年12月28日"];
			const comma = language === "en-US" ? "," : "";
			expect(formatDateTime(at)).toBe(`${year}${comma} ${time}`);
			expect(formatTimestamp(at)).toBe(`${year}${comma} ${time}:25`);
			expect(formatShortTimestamp(at, at)).toBe(`${day}${comma} ${time}`);
		},
	);
});
