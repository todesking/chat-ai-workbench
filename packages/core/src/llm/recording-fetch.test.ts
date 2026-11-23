import { describe, expect, it } from "vitest";
import { isQuotaError, parseRetryAfter, sleep } from "./recording-fetch.ts";

describe("parseRetryAfter", () => {
	const now = Date.parse("2026-01-01T00:00:00Z");

	it("prefers retry-after-ms", () => {
		const headers = new Headers({
			"retry-after-ms": "1500",
			"retry-after": "9",
		});
		expect(parseRetryAfter(headers, now)).toBe(1500);
	});

	it("reads retry-after as seconds or an HTTP date", () => {
		expect(parseRetryAfter(new Headers({ "retry-after": "3" }), now)).toBe(
			3000,
		);
		expect(
			parseRetryAfter(
				new Headers({ "retry-after": "Thu, 01 Jan 2026 00:00:10 GMT" }),
				now,
			),
		).toBe(10_000);
	});

	it("ignores missing or invalid values and clamps negatives", () => {
		expect(parseRetryAfter(new Headers(), now)).toBeUndefined();
		expect(
			parseRetryAfter(new Headers({ "retry-after": "soon" }), now),
		).toBeUndefined();
		expect(parseRetryAfter(new Headers({ "retry-after": "-5" }), now)).toBe(0);
	});
});

describe("isQuotaError", () => {
	it("detects insufficient_quota codes", () => {
		expect(
			isQuotaError('{"error":{"type":"insufficient_quota","code":null}}'),
		).toBe(true);
		expect(isQuotaError('{"error":{"code": "insufficient_quota"}}')).toBe(true);
		expect(isQuotaError('{"error":{"type":"rate_limit_error"}}')).toBe(false);
	});
});

describe("sleep", () => {
	it("rejects right away when the signal aborts", async () => {
		const controller = new AbortController();
		const promise = sleep(60_000, controller.signal);
		controller.abort();
		await expect(promise).rejects.toMatchObject({ name: "AbortError" });
	});
});
