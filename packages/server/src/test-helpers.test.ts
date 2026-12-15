import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "./errors.ts";
import {
	createTestContext,
	declaredErrors,
	expectError,
	type TestContext,
	undeclaredError,
} from "./test-helpers.ts";

function errorResponse(codes: string[]) {
	return {
		description: "Error",
		content: {
			"application/json": {
				schema: {
					type: "object",
					properties: {
						error: {
							type: "object",
							properties: { code: { type: "string", enum: codes } },
						},
					},
				},
			},
		},
	};
}

const declared = declaredErrors({
	paths: {
		"/api/things/{id}": {
			delete: {
				responses: {
					204: { description: "Deleted" },
					404: errorResponse(["not_found"]),
					409: errorResponse(["config_invalid"]),
				},
			},
		},
	},
});

const body = (code: string) => ({ error: { code, message: "failed" } });

describe("undeclaredError", () => {
	it("accepts the codes declared for the route and status", () => {
		expect(
			undeclaredError(
				declared,
				"DELETE",
				"/api/things/1",
				404,
				body("not_found"),
			),
		).toBeUndefined();
		expect(
			undeclaredError(
				declared,
				"delete",
				"/api/things/a%2Fb",
				409,
				body("config_invalid"),
			),
		).toBeUndefined();
	});

	it("reports codes the route does not declare for the status", () => {
		expect(
			undeclaredError(
				declared,
				"DELETE",
				"/api/things/1",
				409,
				body("not_found"),
			),
		).toContain("DELETE /api/things/1 returned 409 not_found");
		expect(
			undeclaredError(
				declared,
				"DELETE",
				"/api/things/1",
				400,
				body("validation_error"),
			),
		).toContain("declared for 400: none");
	});

	it("reports error responses of the API without an error body", () => {
		expect(
			undeclaredError(declared, "DELETE", "/api/things/1", 404, "Not Found"),
		).toContain("without an error body");
		expect(
			undeclaredError(declared, "GET", "/auth/callback", 400, "<html>"),
		).toBeUndefined();
	});

	it("gives requests no route handles the common errors and not_found", () => {
		for (const [method, path] of [
			["GET", "/api/things/1"],
			["DELETE", "/api/things/1/more"],
			["GET", "/nope"],
		] as const) {
			expect(
				undeclaredError(declared, method, path, 404, body("not_found")),
			).toBeUndefined();
			expect(
				undeclaredError(declared, method, path, 403, body("forbidden_host")),
			).toBeUndefined();
			expect(
				undeclaredError(declared, method, path, 409, body("config_invalid")),
			).toBeDefined();
		}
	});
});

describe("createTestContext().request", () => {
	let t: TestContext | undefined;

	afterEach(async () => {
		await t?.close();
		t = undefined;
	});

	it("fails when a route returns an error code it does not declare", async () => {
		t = createTestContext({
			app: {
				backup: () => {
					throw new ApiError(409, "config_invalid", "not declared");
				},
			},
		});
		await expect(t.request("/api/backup", { method: "POST" })).rejects.toThrow(
			"POST /api/backup returned 409 config_invalid, which its route does not declare",
		);
	});

	it("passes declared error responses through", async () => {
		t = createTestContext();
		await expectError(
			t.request("/api/conversations/missing"),
			404,
			"not_found",
		);
	});
});
