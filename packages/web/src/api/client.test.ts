import { describe, expect, it } from "vitest";
import { ApiError, apiCall, client, errorMessage } from "./client.ts";

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("apiCall", () => {
	it("returns the parsed success body", async () => {
		const body = await apiCall(
			client.api.health.$get(undefined, {
				fetch: async () => jsonResponse({ status: "ok" }, 200),
			}),
		);
		expect(body).toEqual({ status: "ok" });
	});

	it("turns the error envelope into an ApiError", async () => {
		const error = await apiCall(
			client.api.conversations[":id"].$get(
				{ param: { id: "missing" } },
				{
					fetch: async () =>
						jsonResponse(
							{
								error: {
									code: "not_found",
									message: "conversation missing not found",
									details: { id: "missing" },
								},
							},
							404,
						),
				},
			),
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			status: 404,
			code: "not_found",
			message: "conversation missing not found",
			details: { id: "missing" },
			isClientError: true,
		});
	});

	it("keeps codes the client does not know", async () => {
		const error = await apiCall(
			client.api.health.$get(undefined, {
				fetch: async () =>
					jsonResponse(
						{ error: { code: "added_later", message: "Something new" } },
						409,
					),
			}),
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) return;
		expect(error).toMatchObject({ status: 409, code: "added_later" });
		expect(error.hasCode("config_invalid")).toBe(false);
		// @ts-expect-error: not a code of the API
		expect(error.hasCode("added_later")).toBe(true);
		expect(
			new ApiError(409, "config_invalid", "").hasCode("config_invalid"),
		).toBe(true);
	});

	it("handles responses without the envelope", async () => {
		const error = await apiCall(
			client.api.health.$get(undefined, {
				fetch: async () => new Response("Bad gateway", { status: 502 }),
			}),
		).catch((e: unknown) => e);
		expect(error).toMatchObject({ status: 502, code: "http_error" });
	});

	it("reports network failures", async () => {
		const error = await apiCall(
			client.api.health.$get(undefined, {
				fetch: async () => {
					throw new TypeError("Failed to fetch");
				},
			}),
		).catch((e: unknown) => e);
		expect(error).toMatchObject({
			status: 0,
			code: "network_error",
			message: "Failed to fetch",
		});
		expect(errorMessage(error)).toBe("Failed to fetch");
	});
});
