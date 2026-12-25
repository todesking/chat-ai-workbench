import { createRoute, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import {
	BODY_ERRORS,
	createRouter,
	errorResponses,
	fileUploadHook,
	jsonResponse,
} from "./router.ts";

describe("errorResponses", () => {
	const route = createRoute({
		method: "get",
		path: "/item",
		responses: {
			200: jsonResponse("The item", z.object({ id: z.string() })),
			...errorResponses(BODY_ERRORS, { 404: ["not_found"] }),
		},
	});

	it("declares the common errors and those of the route", () => {
		expect(Object.keys(errorResponses())).toEqual(["400", "403", "500"]);
		expect(Object.keys(route.responses)).toEqual([
			"200",
			"400",
			"403",
			"404",
			"415",
			"500",
		]);
	});

	// Checked by `pnpm typecheck`.
	it("leaves the response bodies checked against their schemas", () => {
		const router = createRouter();
		router.openapi(route, (c) => c.json({ id: "1" }, 200));
		// @ts-expect-error: the id is not a string
		router.openapi(route, (c) => c.json({ id: 1 }, 200));
		// @ts-expect-error: no id
		router.openapi(route, (c) => c.json({}, 200));
		// @ts-expect-error: not the body of an error
		router.openapi(route, (c) => c.json({ id: "1" }, 404));
		// @ts-expect-error: not a declared status
		router.openapi(route, (c) => c.json({ id: "1" }, 201));
	});
});

describe("fileUploadHook", () => {
	const { error } = z.object({ id: z.string() }).safeParse({});

	it.each<["form" | "param", string]>([
		["form", "bad_request"],
		["param", "validation_error"],
	])("fails an invalid %s with %s", (target, code) => {
		if (error === undefined) throw new Error("no error");
		expect(() => fileUploadHook({ target, success: false, error })).toThrow(
			expect.objectContaining({ status: 400, code }),
		);
	});
});
