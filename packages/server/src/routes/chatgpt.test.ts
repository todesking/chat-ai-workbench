import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CHATGPT_AUTHORIZE_URL,
	CHATGPT_JWKS_URL,
	CHATGPT_REVOKE_URL,
	CHATGPT_TOKEN_URL,
} from "@caw/core/testing";
import {
	ChatGptLoginSchema,
	ChatGptStatusSchema,
	type Config,
	ProviderSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	followEvents,
	type TestContext,
	testConfig,
} from "../test-helpers.ts";

const FULL_SCOPE =
	"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const SECRETS = [
	"access-secret",
	"refresh-secret",
	"id-secret",
	"auth-code-secret",
];

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = {
	...keys.publicKey.export({ format: "jwk" }),
	kid: "k1",
	alg: "RS256",
	use: "sig",
};

function signIdToken(claims: Record<string, unknown>): string {
	const encode = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	const input = `${encode({ alg: "RS256", kid: "k1", typ: "JWT" })}.${encode(claims)}`;
	const signature = createSign("RSA-SHA256")
		.update(input)
		.sign(keys.privateKey)
		.toString("base64url");
	return `${input}.${signature}`;
}

type OAuthCall = { url: string; form: URLSearchParams };

let t: TestContext;
let calls: OAuthCall[];
let revokeStatus: number;
// Makes the token endpoint refuse with this error.
let tokenError: string | undefined;
// The nonce of the sign-in whose code the token endpoint exchanges.
let nonce: string;
let idTokens: string[];

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

const chatgptFetch: typeof fetch = async (input, init) => {
	const url = String(input);
	if (url === CHATGPT_JWKS_URL) return jsonResponse({ keys: [publicJwk] });
	const form = new URLSearchParams(String(init?.body ?? ""));
	calls.push({ url, form });
	if (url === CHATGPT_TOKEN_URL) {
		if (tokenError !== undefined)
			return jsonResponse({ error: tokenError }, 400);
		const now = Math.floor(Date.now() / 1000);
		const idToken = signIdToken({
			iss: "https://auth.openai.com",
			aud: form.get("client_id"),
			sub: "user-123",
			email: "user@example.com",
			nonce,
			iat: now,
			exp: now + 3600,
		});
		idTokens.push(idToken);
		return jsonResponse({
			access_token: "access-secret-new",
			refresh_token: "refresh-secret-new",
			id_token: idToken,
			token_type: "Bearer",
			expires_in: 3600,
			scope: FULL_SCOPE,
		});
	}
	if (url === CHATGPT_REVOKE_URL) {
		return revokeStatus === 200
			? new Response(null, { status: 200 })
			: jsonResponse(
					{
						error: "server_error",
						error_description: `Cannot revoke ${form.get("token")}`,
					},
					revokeStatus,
				);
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
	for (const secret of [...SECRETS, ...idTokens]) {
		expect(text).not.toContain(secret);
	}
}

// Starts a sign-in and returns its state.
async function startLogin(provider = "g"): Promise<string> {
	const login = await expectJson(
		t.request(`/api/providers/${provider}/chatgpt/login`, { method: "POST" }),
		200,
		ChatGptLoginSchema,
	);
	const params = new URL(login.authorizeUrl).searchParams;
	nonce = params.get("nonce") ?? "";
	return params.get("state") ?? "";
}

function callback(params: Record<string, string>): Promise<Response> {
	return t.request(`/auth/callback?${new URLSearchParams(params)}`);
}

async function signIn(provider = "g"): Promise<void> {
	const state = await startLogin(provider);
	const res = await callback({
		code: "auth-code-secret",
		state,
		client_id: "oaiapp_new",
		scope: FULL_SCOPE,
	});
	expect(res.status).toBe(200);
	calls = [];
}

beforeEach(() => {
	calls = [];
	revokeStatus = 200;
	tokenError = undefined;
	nonce = "";
	idTokens = [];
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
		await signIn();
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
		expect(calls[0]?.form.get("token")).toBe("refresh-secret-new");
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

	it("logs a failed revocation without tokens and codes", async () => {
		await signIn();
		revokeStatus = 500;
		await t.request("/api/providers/g/chatgpt/logout", { method: "POST" });
		expect(t.warnings).toEqual([
			expect.stringContaining(
				'Failed to revoke the ChatGPT refresh token for provider "g"',
			),
		]);
		expectNoSecrets(t.warnings.join("\n"));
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

describe("GET /auth/callback", () => {
	it("completes the sign-in and returns a page without codes or tokens", async () => {
		const state = await startLogin();
		const res = await callback({
			code: "auth-code-secret",
			state,
			client_id: "oaiapp_new",
			scope: FULL_SCOPE,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toMatch(/^text\/html/);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const html = await res.text();
		expect(html).toContain("Signed in to ChatGPT. You can close this tab.");
		expectNoSecrets(html);

		expect(calls.map((c) => c.url)).toEqual([CHATGPT_TOKEN_URL]);
		expect(calls[0]?.form.get("code")).toBe("auth-code-secret");
		expect(calls[0]?.form.get("redirect_uri")).toBe(
			"http://127.0.0.1:8787/auth/callback",
		);
		expect(
			await expectJson(
				t.request("/api/providers/g/chatgpt"),
				200,
				ChatGptStatusSchema,
			),
		).toMatchObject({ status: "signed-in", email: "user@example.com" });
		expect(JSON.parse(readFileSync(authFile(), "utf8"))).toMatchObject({
			providers: {
				g: {
					clientId: "oaiapp_new",
					status: "signed-in",
					accessToken: "access-secret-new",
					refreshToken: "refresh-secret-new",
				},
			},
		});
	});

	it("fails without exchanging the code when the state does not match", async () => {
		await startLogin();
		const res = await callback({
			code: "auth-code-secret",
			state: "forged-state",
			scope: FULL_SCOPE,
		});
		expect(res.status).toBe(400);
		expect(res.headers.get("content-type")).toMatch(/^text\/html/);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const html = await res.text();
		expect(html).toContain("ChatGPT sign-in failed");
		expect(html).toContain("Unknown or already used sign-in request");
		expectNoSecrets(html);
		expect(calls).toEqual([]);
		expect(t.chatgptAuth.status("g").status).toBe("signed-out");
	});

	it("fails without exchanging the code when access is denied", async () => {
		const state = await startLogin();
		const res = await callback({
			state,
			error: "access_denied",
			error_description: "<script>alert(1)</script>",
		});
		expect(res.status).toBe(400);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const html = await res.text();
		expect(html).toContain("access_denied");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).not.toContain("<script>");
		expect(calls).toEqual([]);
		expect(t.chatgptAuth.status("g").status).toBe("signed-out");
	});

	it("is not shadowed by the web app's index.html fallback", async () => {
		const webRoot = mkdtempSync(join(tmpdir(), "caw-web-"));
		try {
			writeFileSync(
				join(webRoot, "index.html"),
				"<!doctype html><title>app</title>",
			);
			await t.close();
			t = createTestContext({
				config: chatgptConfig(),
				chatgptFetch,
				app: { webRoot },
			});
			const state = await startLogin();
			const res = await callback({
				code: "auth-code-secret",
				state,
				client_id: "oaiapp_new",
				scope: FULL_SCOPE,
			});
			expect(res.status).toBe(200);
			const html = await res.text();
			expect(html).toContain("Signed in to ChatGPT");
			expect(html).not.toContain("<title>app</title>");
			expect(await (await t.request("/settings")).text()).toContain(
				"<title>app</title>",
			);
		} finally {
			rmSync(webRoot, { recursive: true, force: true });
		}
	});

	it("rejects foreign Hosts and Origins", async () => {
		const state = await startLogin();
		await expectError(
			t.request(`/auth/callback?state=${state}`, {
				headers: { host: "evil.example" },
			}),
			403,
			"forbidden_host",
		);
		await expectError(
			t.request(`/auth/callback?state=${state}`, {
				headers: { origin: "http://evil.example" },
			}),
			403,
			"forbidden_origin",
		);
		expect(calls).toEqual([]);
	});
});

describe("provider changes", () => {
	function savedProviders(): Record<string, unknown> {
		return JSON.parse(readFileSync(authFile(), "utf8")).providers;
	}

	it("revokes and removes the sign-in when a chatgpt provider is deleted", async () => {
		await signIn();
		const res = await t.request("/api/providers/g", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(calls.map((c) => c.url)).toEqual([CHATGPT_REVOKE_URL]);
		expect(calls[0]?.form.get("token")).toBe("refresh-secret-new");
		expect(savedProviders()).toEqual({});
		expect(t.store.getConfig().providers).not.toHaveProperty("g");
	});

	it("deletes the provider even if the revocation fails", async () => {
		await signIn();
		revokeStatus = 500;
		const res = await t.request("/api/providers/g", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(calls.length).toBeGreaterThan(0);
		expect(savedProviders()).toEqual({});
		expect(t.store.getConfig().providers).not.toHaveProperty("g");
	});

	it("revokes and removes the sign-in when the type changes from chatgpt", async () => {
		await signIn();
		await expectJson(
			t.json("PUT", "/api/providers/g", { type: "chatgpt", models: ["x"] }),
			200,
			ProviderSchema,
		);
		expect(calls).toEqual([]);
		expect(t.chatgptAuth.status("g").status).toBe("signed-in");

		await expectJson(
			t.json("PUT", "/api/providers/g", {
				type: "openai",
				apiKey: { env: "OPENAI_API_KEY" },
			}),
			200,
			ProviderSchema,
		);
		expect(calls.map((c) => c.url)).toEqual([CHATGPT_REVOKE_URL]);
		expect(savedProviders()).toEqual({});
	});

	it("leaves the sign-in alone when another provider is deleted", async () => {
		await signIn();
		const res = await t.request("/api/providers/mock", { method: "DELETE" });
		expect(res.status).toBe(204);
		expect(calls).toEqual([]);
		expect(t.chatgptAuth.status("g").status).toBe("signed-in");
	});
});

describe("app events", () => {
	const signInChanged = { type: "chatgpt", provider: "g" };

	it("report sign-ins and sign-outs", async () => {
		const events = await followEvents(t);
		await signIn();
		expect(await events.received()).toEqual([signInChanged]);
		await t.request("/api/providers/g/chatgpt/logout", { method: "POST" });
		expect(await events.received()).toEqual([signInChanged]);
	});

	it("report a sign-in that can no longer be refreshed", async () => {
		seedSignIn();
		tokenError = "invalid_grant";
		t.chatgptAuth.requestRefresh("g");
		const events = await followEvents(t);
		await t.request("/api/providers/g/models");
		expect(await events.received()).toEqual([signInChanged]);
		expect(t.chatgptAuth.status("g").status).toBe("needs-sign-in");
	});

	it("report the sign-in removed with its provider", async () => {
		seedSignIn();
		const events = await followEvents(t);
		await t.request("/api/providers/g", { method: "DELETE" });
		expect(await events.received()).toEqual([
			{ type: "config" },
			signInChanged,
		]);
	});
});
