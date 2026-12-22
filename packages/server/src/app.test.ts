import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorCodeSchema } from "@caw/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import {
	createTestContext,
	expectError,
	expectJson,
	TEST_PORT,
	type TestContext,
} from "./test-helpers.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext();
});

afterEach(async () => {
	await t.close();
});

describe("GET /api/health", () => {
	it("returns ok", async () => {
		const res = await t.request("/api/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok" });
	});
});

describe("GET /api/openapi.json", () => {
	it("matches the recorded document", async () => {
		const res = await t.request("/api/openapi.json");
		expect(res.status).toBe(200);
		const doc: unknown = await res.json();
		await expect(`${JSON.stringify(doc, null, "\t")}\n`).toMatchFileSnapshot(
			"./__snapshots__/openapi.json",
		);
	});

	it("does not take on the nullability of the places generations are used in", async () => {
		const doc = await expectJson(
			t.request("/api/openapi.json"),
			200,
			z.looseObject({
				components: z.looseObject({
					schemas: z.record(z.string(), z.record(z.string(), z.unknown())),
				}),
			}),
		);
		const { Generation, MessageGeneration } = doc.components.schemas;
		expect(Generation).toMatchObject({ type: "object" });
		expect(Generation).not.toHaveProperty("nullable");
		expect(MessageGeneration).toMatchObject({
			type: "object",
			description: "Summary of the generation that wrote an assistant message",
		});
		expect(MessageGeneration).not.toHaveProperty("nullable");
	});

	it("publishes the OpenAPI document for every route", async () => {
		const doc = await expectJson(
			t.request("/api/openapi.json"),
			200,
			z.looseObject({
				openapi: z.string(),
				info: z.looseObject({ title: z.string() }),
				paths: z.record(z.string(), z.record(z.string(), z.unknown())),
				components: z.looseObject({
					schemas: z.record(z.string(), z.unknown()),
				}),
			}),
		);
		expect(doc.openapi).toBe("3.0.0");
		const operations = Object.entries(doc.paths).flatMap(([path, methods]) =>
			Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
		);
		expect(operations.sort()).toEqual(
			[
				"GET /api/conversations",
				"POST /api/conversations",
				"POST /api/conversations/import",
				"GET /api/conversations/{id}",
				"PATCH /api/conversations/{id}",
				"DELETE /api/conversations/{id}",
				"POST /api/conversations/{id}/restore",
				"POST /api/conversations/{id}/seen",
				"POST /api/conversations/{id}/title-generations",
				"POST /api/conversations/{id}/messages",
				"POST /api/conversations/{id}/purge",
				"GET /api/conversations/{id}/effective-settings",
				"GET /api/projects",
				"POST /api/projects",
				"GET /api/projects/{id}",
				"PATCH /api/projects/{id}",
				"DELETE /api/projects/{id}",
				"POST /api/projects/{id}/restore",
				"POST /api/projects/{id}/purge",
				"GET /api/projects/{id}/documents",
				"POST /api/projects/{id}/documents",
				"POST /api/projects/{id}/documents/upload",
				"GET /api/projects/{id}/documents/{documentId}",
				"PATCH /api/projects/{id}/documents/{documentId}",
				"DELETE /api/projects/{id}/documents/{documentId}",
				"GET /api/generations",
				"GET /api/generations/{id}",
				"GET /api/generations/{id}/input",
				"GET /api/generations/{id}/steps/{step}/raw",
				"GET /api/generations/{id}/calls/{call}/context",
				"GET /api/generations/{id}/events",
				"POST /api/generations/{id}/abort",
				"GET /api/config/status",
				"GET /api/config/app",
				"PATCH /api/config/app",
				"GET /api/providers",
				"PUT /api/providers/{id}",
				"DELETE /api/providers/{id}",
				"GET /api/providers/{id}/models",
				"GET /api/providers/{id}/chatgpt",
				"POST /api/providers/{id}/chatgpt/login",
				"POST /api/providers/{id}/chatgpt/logout",
				"PUT /api/secrets/{name}",
				"DELETE /api/secrets/{name}",
				"GET /api/presets",
				"POST /api/presets",
				"PATCH /api/presets/{id}",
				"DELETE /api/presets/{id}",
				"POST /api/backup",
				"POST /api/blobs",
				"GET /api/blobs/{hash}",
				"GET /api/tools",
				"PUT /api/tools/{name}/options",
				"GET /api/search",
				"GET /api/events",
			].sort(),
		);
		expect(Object.keys(doc.components.schemas)).toEqual(
			expect.arrayContaining([
				"Conversation",
				"Message",
				"Generation",
				"GenerationSummary",
				"GenerationPage",
				"GenerationInput",
				"ToolInfo",
				"PostMessagesBody",
				"Provider",
				"ChatGptStatus",
				"ChatGptLogin",
				"Preset",
				"AppSettings",
				"ConfigStatus",
				"Project",
				"ProjectDocument",
				"ProjectDocumentDetail",
				"UploadProjectDocumentBody",
			]),
		);
		const generation = JSON.stringify(doc.components.schemas.Generation);
		for (const type of [
			"text",
			"reasoning",
			"file",
			"tool-call",
			"tool-result",
		]) {
			expect(generation).toContain(`"enum":["${type}"]`);
		}
		expect(generation).toContain('"toolRuns"');
	});

	it("lists the error codes of each route's error responses", async () => {
		const ErrorResponseSchema = z.object({
			description: z.string(),
			content: z.object({
				"application/json": z.object({
					schema: z.looseObject({
						properties: z.looseObject({
							error: z.looseObject({
								properties: z.looseObject({
									code: z.object({
										type: z.literal("string"),
										enum: z.array(ApiErrorCodeSchema).nonempty(),
									}),
								}),
							}),
						}),
					}),
				}),
			}),
		});
		const doc = await expectJson(
			t.request("/api/openapi.json"),
			200,
			z.looseObject({
				paths: z.record(
					z.string(),
					z.record(
						z.string(),
						z.looseObject({ responses: z.record(z.string(), z.unknown()) }),
					),
				),
			}),
		);
		const errorCodes = (method: string, path: string) => {
			const responses = doc.paths[path]?.[method]?.responses ?? {};
			return Object.fromEntries(
				Object.entries(responses)
					.filter(([status]) => Number(status) >= 400)
					.map(([status, response]) => [
						status,
						ErrorResponseSchema.parse(response).content["application/json"]
							.schema.properties.error.properties.code.enum,
					]),
			);
		};

		for (const [path, methods] of Object.entries(doc.paths)) {
			for (const method of Object.keys(methods)) {
				expect(errorCodes(method, path)).toMatchObject({
					400: expect.arrayContaining(["validation_error"]),
					403: ["forbidden_host", "forbidden_origin"],
					500: ["internal_error"],
				});
			}
		}
		expect(errorCodes("post", "/api/conversations/{id}/purge")).toEqual({
			400: ["validation_error"],
			403: ["forbidden_host", "forbidden_origin"],
			404: ["not_found"],
			409: ["not_deleted"],
			500: ["internal_error"],
		});
		expect(errorCodes("get", "/api/search")).toEqual({
			400: ["validation_error", "invalid_query", "invalid_cursor"],
			403: ["forbidden_host", "forbidden_origin"],
			500: ["internal_error"],
		});
		expect(errorCodes("patch", "/api/config/app")).toEqual({
			400: ["validation_error", "bad_request"],
			403: ["forbidden_host", "forbidden_origin"],
			409: ["config_invalid"],
			415: ["unsupported_media_type"],
			500: ["internal_error"],
		});
		expect(errorCodes("post", "/api/projects/{id}/documents/upload")).toEqual({
			400: ["validation_error", "bad_request", "invalid_document"],
			403: ["forbidden_host", "forbidden_origin"],
			404: ["not_found"],
			409: ["project_deleted"],
			413: ["document_too_large"],
			415: ["unsupported_media_type"],
			500: ["internal_error"],
		});
		expect(errorCodes("post", "/api/projects/{id}/purge")).toEqual({
			400: ["validation_error"],
			403: ["forbidden_host", "forbidden_origin"],
			404: ["not_found"],
			409: ["not_deleted"],
			500: ["internal_error"],
		});
		expect(
			errorCodes("post", "/api/conversations/{id}/messages"),
		).toMatchObject({
			409: [
				"parent_streaming",
				"provider_not_found",
				"settings_not_configured",
			],
			503: ["shutting_down"],
		});
	});
});

describe("unknown routes", () => {
	it("returns a JSON 404 under /api", async () => {
		await expectError(t.request("/api/nope"), 404, "not_found");
		await expectError(t.request("/nope"), 404, "not_found");
	});
});

describe("Host and Origin checks", () => {
	it("accepts localhost and 127.0.0.1 on the listening port", async () => {
		for (const host of [`localhost:${TEST_PORT}`, `127.0.0.1:${TEST_PORT}`]) {
			const res = await t.request("/api/conversations", { headers: { host } });
			expect(res.status).toBe(200);
		}
	});

	it("rejects other Host headers", async () => {
		for (const host of [
			"evil.example:8787",
			"localhost",
			"localhost:1234",
			`attacker.localhost:${TEST_PORT}`,
			`[::1]:${TEST_PORT}`,
		]) {
			const error = await expectError(
				t.request("/api/conversations", { headers: { host } }),
				403,
				"forbidden_host",
			);
			expect(error.message).toContain(host.toLowerCase());
		}
	});

	it("allows requests without Origin (CLI clients)", async () => {
		const res = await t.json("POST", "/api/conversations", { title: "cli" });
		expect(res.status).toBe(201);
	});

	it("allows the app's own origin", async () => {
		for (const origin of [
			`http://localhost:${TEST_PORT}`,
			`http://127.0.0.1:${TEST_PORT}`,
		]) {
			const res = await t.request("/api/conversations", {
				method: "POST",
				headers: { origin },
			});
			expect(res.status).toBe(201);
		}
	});

	it("rejects other origins before doing anything", async () => {
		for (const origin of [
			"https://evil.example",
			"null",
			`http://localhost:${TEST_PORT + 1}`,
			`https://localhost:${TEST_PORT}`,
			"http://localhost:5173",
		]) {
			await expectError(
				t.request("/api/conversations", {
					method: "POST",
					headers: { origin },
				}),
				403,
				"forbidden_origin",
			);
		}
		const list = await t.request("/api/conversations");
		expect(await list.json()).toMatchObject({ items: [] });
	});

	it("checks the port lazily", async () => {
		await t.close();
		let port = 0;
		t = createTestContext({ app: { port: () => port } });
		port = 4321;
		const res = await t.request("/api/health", {
			headers: { host: "localhost:4321" },
		});
		expect(res.status).toBe(200);
	});
});

describe("web app", () => {
	let webRoot: string;

	beforeEach(async () => {
		webRoot = mkdtempSync(join(tmpdir(), "caw-web-"));
		mkdirSync(join(webRoot, "assets"));
		writeFileSync(
			join(webRoot, "index.html"),
			"<!doctype html><title>app</title>",
		);
		writeFileSync(join(webRoot, "assets", "app.js"), "console.log(1);");
		await t.close();
		t = createTestContext({ app: { webRoot } });
	});

	afterEach(() => {
		rmSync(webRoot, { recursive: true, force: true });
	});

	it("serves static files and falls back to index.html outside /api", async () => {
		const asset = await t.request("/assets/app.js");
		expect(asset.status).toBe(200);
		expect(await asset.text()).toBe("console.log(1);");

		for (const path of ["/", "/c/some-conversation", "/settings/providers"]) {
			const res = await t.request(path);
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toMatch(/^text\/html/);
			expect(await res.text()).toContain("<title>app</title>");
		}
	});

	it("keeps JSON 404s under /api and protects static files too", async () => {
		await expectError(t.request("/api/nope"), 404, "not_found");
		await expectError(t.request("/api"), 404, "not_found");
		await expectError(
			t.request("/", { headers: { host: "evil.example" } }),
			403,
			"forbidden_host",
		);
	});
});
