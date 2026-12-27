import { describe, expect, it } from "vitest";
import { ApiError } from "./client.ts";
import { createQueryClient } from "./query-client.ts";

describe("createQueryClient", () => {
	it("does not retry client errors", () => {
		const retry = createQueryClient().getDefaultOptions().queries?.retry;
		expect(typeof retry).toBe("function");
		if (typeof retry !== "function") return;
		expect(retry(0, new ApiError(404, "not_found", "x"))).toBe(false);
		expect(retry(0, new ApiError(503, "http_error", "x"))).toBe(true);
		expect(retry(2, new ApiError(503, "http_error", "x"))).toBe(false);
	});
});
