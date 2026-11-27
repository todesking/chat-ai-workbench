import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	CHATGPT_AUTHORIZE_URL,
	CHATGPT_JWKS_URL,
	CHATGPT_REVOKE_URL,
	type Config,
} from "@caw/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatGptLoginSchema, ChatGptStatusSchema } from "../schemas.ts";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
	testConfig,
} from "../test-helpers.ts";

const FULL_SCOPE =
	"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const SECRETS = ["access-secret", "refresh-secret", "id-secret"];

type OAuthCall = { url: string; form: URLSearchParams };

let t: TestContext;
let calls: OAuthCall[];
let revokeStatus: number;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

const chatgptFetch: typeof fetch = async (input, init) => {
	const url = String(input);
	if (url === CHATGPT_JWKS_URL) return jsonResponse({ keys: [] });
	calls.push({ url, form: new URLSearchParams(String(init?.body ?? "")) });
	if (url === CHATGPT_REVOKE_URL) {
		return revokeStatus === 200
			? new Response(null, { status: 200 })
			: jsonResponse({ error: "server_error" }, revokeStatus);
	}
	throw new Error(`unexpected request to ${url}`);
};

function chatgptConfig(): Config {
	const config = testConfig();
	return {
		...config,
		providers: { ...config.providers, g: { type: "chatgpt" } },
	};
}

function authFile(): string {
	return join(t.dataDir, "chatgpt-auth.json");
}

function seedSignIn(provider = "g"): void {
	writeFileSync(
		authFile(),
		JSON.stringify({
			hostId: "urn:uuid:host",
			providers: {
				[provider]: {
					clientId: "oaiapp_saved",
					subject: "user-123",
					email: "user@example.com",
					status: "signed-in",
					idToken: "id-secret",
					accessToken: "access-secret",
					refreshToken: "refresh-secret",
					expiresAt: 1_900_000_000_000,
					earliestRefreshAt: 0,
					scopes: FULL_SCOPE.split(" "),
					savedAt: 0,
				},
			},
		}),
		{ mode: 0o600 },
	);
}

function expectNoSecrets(text: string): void {
	for (const secret of SECRETS) expect(text).not.toContain(secret);
}

beforeEach(() => {
	calls = [];
	revokeStatus = 200;
	t = createTestContext({ config: chatgptConfig(), chatgptFetch });
});

afterEach(async () => {
	await t.close();
});

describe("GET /api/providers/:name/chatgpt", () => {
	it("returns the sign-in state without token values", async () => {
		expect(
			await expectJson(
				t.request("/api/providers/g/chatgpt"),
				200,
				ChatGptStatusSchema,
			),
		).toEqual({ status: "signed-out", email: null, expiresAt: null });

		seedSignIn();
		const res = await t.request("/api/providers/g/chatgpt");
		expectNoSecrets(await res.clone().text());
		expect(await expectJson(res, 200, ChatGptStatusSchema)).toEqual({
			status: "signed-in",
			email: "user@example.com",
			expiresAt: 1_900_000_000_000,
		});
	});
});

describe("POST /api/providers/:name/chatgpt/login", () => {
	it("returns an authorization URL redirecting to 127.0.0.1 on the server's port", async () => {
		const before = Date.now();
		const login = await expectJson(
			t.request("/api/providers/g/chatgpt/login", { method: "POST" }),
			200,
			ChatGptLoginSchema,
		);
		const url = new URL(login.authorizeUrl);
		expect(`${url.origin}${url.pathname}`).toBe(CHATGPT_AUTHORIZE_URL);
		expect(url.searchParams.get("redirect_uri")).toBe(
			"http://127.0.0.1:8787/auth/callback",
		);
		expect(url.searchParams.get("state")).toMatch(/^[\w-]{20,}$/);
		expect(login.expiresAt).toBeGreaterThan(before);
		expect(calls).toEqual([]);
	});
});

describe("POST /api/providers/:name/chatgpt/logout", () => {
	it("revokes the refresh token and returns the signed-out state", async () => {
		seedSignIn();
		const res = await t.request("/api/providers/g/chatgpt/logout", {
			method: "POST",
		});
		expectNoSecrets(await res.clone().text());
		expect(await expectJson(res, 200, ChatGptStatusSchema)).toEqual({
			status: "signed-out",
			email: "user@example.com",
			expiresAt: null,
		});
		expect(calls.map((c) => c.url)).toEqual([CHATGPT_REVOKE_URL]);
		expect(calls[0]?.form.get("token")).toBe("refresh-secret");
		expectNoSecrets(readFileSync(authFile(), "utf8"));
	});

	it("signs out even if the revocation fails", async () => {
		seedSignIn();
		revokeStatus = 500;
		expect(
			await expectJson(
				t.request("/api/providers/g/chatgpt/logout", { method: "POST" }),
				200,
				ChatGptStatusSchema,
			),
		).toMatchObject({ status: "signed-out" });
		expectNoSecrets(readFileSync(authFile(), "utf8"));
	});
});

describe("ChatGPT routes on other providers", () => {
	it("return 404 for unknown providers and 400 for other types", async () => {
		const routes: [string, string][] = [
			["GET", "/chatgpt"],
			["POST", "/chatgpt/login"],
			["POST", "/chatgpt/logout"],
		];
		for (const [method, suffix] of routes) {
			await expectError(
				t.request(`/api/providers/missing${suffix}`, { method }),
				404,
				"not_found",
			);
			await expectError(
				t.request(`/api/providers/mock${suffix}`, { method }),
				400,
				"invalid_provider_type",
			);
		}
		expect(calls).toEqual([]);
	});
});
