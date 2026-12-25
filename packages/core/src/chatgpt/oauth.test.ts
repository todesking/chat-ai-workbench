import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppEvent } from "@caw/shared";
import {
	type CryptoKey,
	exportJWK,
	generateKeyPair,
	type JWK,
	SignJWT,
} from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type ChatGptAccount, ChatGptAuthFile } from "./auth-file.ts";
import {
	CHATGPT_LOGIN_TTL_MS,
	ChatGptAuth,
	ChatGptAuthError,
	type ChatGptCallbackResult,
} from "./oauth.ts";
import {
	CHATGPT_AUTHORIZE_URL,
	CHATGPT_JWKS_URL,
	CHATGPT_REVOKE_URL,
	CHATGPT_TOKEN_URL,
} from "./oauth-client.ts";

const REDIRECT_URI = "http://127.0.0.1:8787/auth/callback";
const T0 = 1_800_000_000_000;
const FULL_SCOPE =
	"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

type Recorded = { url: string; form: URLSearchParams };
type Handler = (form: URLSearchParams) => Response | Promise<Response>;

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
	const pair = await generateKeyPair("RS256");
	signingKey = pair.privateKey;
	publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
	otherKey = (await generateKeyPair("RS256")).privateKey;
});

let tmp: string;
let path: string;
let now: number;
let warnings: string[];
let requests: Recorded[];
let tokenHandler: Handler;
let revokeHandler: Handler;
let sleeps: number[];
// The sign-in status at each published event.
let changes: { event: AppEvent; status: string }[];

const logger = { warn: (message: string) => warnings.push(message) };

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

const fakeFetch: typeof fetch = async (input, init) => {
	const url = String(input);
	if (url === CHATGPT_JWKS_URL) return json({ keys: [publicJwk] });
	const form = new URLSearchParams(String(init?.body ?? ""));
	requests.push({ url, form });
	if (url === CHATGPT_TOKEN_URL) return tokenHandler(form);
	if (url === CHATGPT_REVOKE_URL) return revokeHandler(form);
	throw new Error(`unexpected request to ${url}`);
};

function createAuth(): ChatGptAuth {
	const auth = new ChatGptAuth({
		path,
		logger,
		fetch: fakeFetch,
		now: () => now,
		sleep: async (ms) => {
			sleeps.push(ms);
		},
		events: {
			publish: (event) =>
				changes.push({ event, status: auth.status("chatgpt").status }),
		},
	});
	return auth;
}

type IdTokenOptions = {
	aud?: string;
	nonce?: string;
	exp?: number;
	key?: CryptoKey;
	iss?: string;
};

function idToken(nonce: string, options: IdTokenOptions = {}): Promise<string> {
	return new SignJWT({
		nonce: options.nonce ?? nonce,
		email: "user@example.com",
	})
		.setProtectedHeader({ alg: "RS256", kid: "k1" })
		.setIssuer(options.iss ?? "https://auth.openai.com")
		.setAudience(options.aud ?? "oaiapp_new")
		.setSubject("user-123")
		.setIssuedAt(Math.floor(now / 1000))
		.setExpirationTime(options.exp ?? Math.floor(now / 1000) + 3600)
		.sign(options.key ?? signingKey);
}

let tokenCounter = 0;

function tokenResponse(extra: Record<string, unknown> = {}) {
	tokenCounter++;
	return {
		access_token: `access-secret-${tokenCounter}`,
		refresh_token: `refresh-secret-${tokenCounter}`,
		token_type: "Bearer",
		expires_in: 3600,
		scope: FULL_SCOPE,
		earliest_refresh_at: Math.floor(now / 1000) + 60,
		...extra,
	};
}

function signedInAccount(
	overrides: Partial<Extract<ChatGptAccount, { status: "signed-in" }>> = {},
): ChatGptAccount {
	return {
		clientId: "oaiapp_saved",
		subject: "user-123",
		email: "user@example.com",
		idToken: "id-secret-0",
		accessToken: "access-secret-0",
		refreshToken: "refresh-secret-0",
		expiresAt: now + 3600_000,
		earliestRefreshAt: now + 60_000,
		scopes: FULL_SCOPE.split(" "),
		savedAt: now,
		status: "signed-in",
		...overrides,
	};
}

function readFile(): string {
	return readFileSync(path, "utf8");
}

function startParams(auth: ChatGptAuth, provider = "chatgpt") {
	const { authorizationUrl } = auth.startLogin(provider, REDIRECT_URI);
	return new URL(authorizationUrl).searchParams;
}

// Starts a login and lets the token endpoint answer with an ID token for the
// login's nonce.
async function login(
	auth: ChatGptAuth,
	options: {
		idToken?: IdTokenOptions;
		tokenExtra?: Record<string, unknown>;
		callback?: Record<string, string>;
	} = {},
): Promise<ChatGptCallbackResult> {
	const params = startParams(auth);
	const nonce = params.get("nonce") ?? "";
	const token = await idToken(nonce, options.idToken);
	tokenHandler = () =>
		json(tokenResponse({ id_token: token, ...options.tokenExtra }));
	return auth.handleCallback({
		code: "auth-code",
		state: params.get("state") ?? "",
		client_id: "oaiapp_new",
		scope: FULL_SCOPE,
		...options.callback,
	});
}

function expectNoSecrets(text: string): void {
	expect(text).not.toMatch(/secret|auth-code/);
}

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-chatgpt-oauth-"));
	path = join(tmp, "chatgpt-auth.json");
	now = T0;
	warnings = [];
	requests = [];
	sleeps = [];
	changes = [];
	tokenHandler = () => {
		throw new Error("unexpected token request");
	};
	revokeHandler = () => new Response(null, { status: 200 });
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("startLogin", () => {
	it("registers a new client with the host id and PKCE", () => {
		const auth = createAuth();
		const { authorizationUrl, expiresAt } = auth.startLogin(
			"chatgpt",
			REDIRECT_URI,
		);
		expect(expiresAt).toBe(T0 + CHATGPT_LOGIN_TTL_MS);
		const url = new URL(authorizationUrl);
		expect(`${url.origin}${url.pathname}`).toBe(CHATGPT_AUTHORIZE_URL);
		const params = url.searchParams;
		const hostId = new ChatGptAuthFile(path, logger).hostId();
		expect(hostId).toMatch(/^urn:uuid:/);
		expect(Object.fromEntries(params)).toMatchObject({
			client_id: "dynamic_agent_client",
			agent_name_hint: "chat-ai-workbench",
			ext_agent_host_id: hostId,
			response_type: "code",
			redirect_uri: REDIRECT_URI,
			scope: FULL_SCOPE,
			resource: "https://api.openai.com/v1",
			code_challenge_method: "S256",
		});
		expect(params.get("state")).toMatch(/^[\w-]{43}$/);
		expect(params.get("nonce")).toMatch(/^[\w-]{43}$/);
		expect(params.get("code_challenge")).toMatch(/^[\w-]{43}$/);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		// The host id stays the same across logins and instances.
		expect(startParams(createAuth()).get("ext_agent_host_id")).toBe(hostId);
	});

	it("reuses the saved client id without the name hint", () => {
		new ChatGptAuthFile(path, logger).set("chatgpt", {
			clientId: "oaiapp_saved",
		});
		const params = startParams(createAuth());
		expect(params.get("client_id")).toBe("oaiapp_saved");
		expect(params.has("agent_name_hint")).toBe(false);
	});

	it("sends a code challenge matching the verifier used in the exchange", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		const token = await idToken(params.get("nonce") ?? "");
		tokenHandler = () => json(tokenResponse({ id_token: token }));
		await auth.handleCallback({
			code: "auth-code",
			state: params.get("state") ?? "",
			client_id: "oaiapp_new",
		});
		const verifier = requests[0]?.form.get("code_verifier") ?? "";
		expect(verifier).toMatch(/^[\w-]{43,128}$/);
		expect(params.get("code_challenge")).toBe(
			createHash("sha256").update(verifier).digest("base64url"),
		);
	});
});

describe("handleCallback", () => {
	it("exchanges the code and saves the sign-in", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		const token = await idToken(params.get("nonce") ?? "");
		let savedBeforeExchange: ChatGptAccount | undefined;
		tokenHandler = () => {
			savedBeforeExchange = new ChatGptAuthFile(path, logger).get("chatgpt");
			return json(tokenResponse({ id_token: token }));
		};
		now += 1000;
		const result = await auth.handleCallback({
			code: "auth-code",
			state: params.get("state") ?? "",
			client_id: "oaiapp_new",
			scope: FULL_SCOPE,
		});
		expect(result).toEqual({ ok: true, provider: "chatgpt" });
		expect(savedBeforeExchange).toEqual({ clientId: "oaiapp_new" });
		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe(CHATGPT_TOKEN_URL);
		expect(Object.fromEntries(requests[0]?.form ?? [])).toEqual({
			grant_type: "authorization_code",
			client_id: "oaiapp_new",
			code: "auth-code",
			code_verifier: expect.any(String),
			redirect_uri: REDIRECT_URI,
			resource: "https://api.openai.com/v1",
		});
		const account = new ChatGptAuthFile(path, logger).get("chatgpt");
		expect(account).toEqual({
			clientId: "oaiapp_new",
			subject: "user-123",
			email: "user@example.com",
			idToken: token,
			accessToken: `access-secret-${tokenCounter}`,
			refreshToken: `refresh-secret-${tokenCounter}`,
			expiresAt: now + 3600_000,
			earliestRefreshAt: (Math.floor(now / 1000) + 60) * 1000,
			scopes: FULL_SCOPE.split(" "),
			savedAt: now,
			status: "signed-in",
		});
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(auth.status("chatgpt")).toEqual({
			status: "signed-in",
			email: "user@example.com",
			expiresAt: now + 3600_000,
		});
	});

	it("rejects unknown and reused states without exchanging", async () => {
		const auth = createAuth();
		expect(
			await auth.handleCallback({ code: "auth-code", state: "unknown" }),
		).toMatchObject({ ok: false, provider: null, code: "invalid-state" });
		expect(await auth.handleCallback({ code: "auth-code" })).toMatchObject({
			ok: false,
			code: "invalid-state",
		});
		const params = startParams(auth);
		const token = await idToken(params.get("nonce") ?? "");
		tokenHandler = () => json(tokenResponse({ id_token: token }));
		const callback = {
			code: "auth-code",
			state: params.get("state") ?? "",
			client_id: "oaiapp_new",
		};
		expect(await auth.handleCallback(callback)).toMatchObject({ ok: true });
		expect(await auth.handleCallback(callback)).toMatchObject({
			ok: false,
			code: "invalid-state",
		});
		expect(requests).toHaveLength(1);
	});

	it("rejects an expired state", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		now += CHATGPT_LOGIN_TTL_MS;
		expect(
			await auth.handleCallback({
				code: "auth-code",
				state: params.get("state") ?? "",
			}),
		).toMatchObject({ ok: false, provider: "chatgpt", code: "expired-state" });
		expect(requests).toHaveLength(0);
	});

	it("discards expired states when another login starts", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		now += CHATGPT_LOGIN_TTL_MS + 1;
		startParams(auth);
		expect(
			await auth.handleCallback({
				code: "auth-code",
				state: params.get("state") ?? "",
			}),
		).toMatchObject({ ok: false, code: "invalid-state" });
	});

	it("does not exchange when the authorization was denied", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		const result = await auth.handleCallback({
			state: params.get("state") ?? "",
			error: "access_denied",
		});
		expect(result).toMatchObject({
			ok: false,
			provider: "chatgpt",
			code: "authorization-denied",
		});
		expect(result.ok || result.message).toContain("access_denied");
		expect(requests).toHaveLength(0);
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toBeUndefined();
	});

	it.each<[string, () => IdTokenOptions, string]>([
		["signature", () => ({ key: otherKey }), "signature verification failed"],
		["audience", () => ({ aud: "oaiapp_other" }), "aud"],
		["issuer", () => ({ iss: "https://example.com" }), "iss"],
		["nonce", () => ({ nonce: "other-nonce" }), "nonce"],
		["expiry", () => ({ exp: Math.floor(T0 / 1000) - 10 }), "exp"],
	])("rejects an ID token with an invalid %s", async (_, options, message) => {
		const auth = createAuth();
		const result = await login(auth, { idToken: options() });
		expect(result).toMatchObject({
			ok: false,
			provider: "chatgpt",
			code: "invalid-id-token",
		});
		expect(result.ok || result.message).toContain(message);
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toEqual({
			clientId: "oaiapp_new",
		});
		expectNoSecrets(JSON.stringify(result));
	});

	it("fails when chatgpt.tokens.use.direct was not granted", async () => {
		const auth = createAuth();
		const result = await login(auth, {
			tokenExtra: { scope: "openid profile email offline_access" },
		});
		expect(result).toMatchObject({ ok: false, code: "missing-scope" });
		expect(auth.status("chatgpt").status).toBe("signed-out");
		expect(readFile()).not.toContain("secret");
	});

	it("reports a failed exchange without token values", async () => {
		const auth = createAuth();
		const params = startParams(auth);
		tokenHandler = () =>
			json({ error: "invalid_grant", error_description: "auth-code" }, 400);
		const result = await auth.handleCallback({
			code: "auth-code",
			state: params.get("state") ?? "",
			client_id: "oaiapp_new",
		});
		expect(result).toMatchObject({
			ok: false,
			code: "token-exchange-failed",
			message: "Token exchange failed: HTTP 400 (invalid_grant)",
		});
		expectNoSecrets(JSON.stringify(result));
	});
});

describe("getAccessToken", () => {
	function save(account: ChatGptAccount = signedInAccount()): void {
		new ChatGptAuthFile(path, logger).set("chatgpt", account);
	}

	function refreshOk(): void {
		tokenHandler = () => json(tokenResponse());
	}

	it("returns the stored token while it is valid", async () => {
		save();
		const auth = createAuth();
		now += 3600_000 - 5 * 60_000 - 1;
		expect(await auth.getAccessToken("chatgpt")).toBe("access-secret-0");
		expect(requests).toHaveLength(0);
	});

	it("refreshes within five minutes of the expiry", async () => {
		save();
		const auth = createAuth();
		refreshOk();
		now += 3600_000 - 5 * 60_000;
		const token = await auth.getAccessToken("chatgpt");
		expect(token).toBe(`access-secret-${tokenCounter}`);
		expect(requests).toHaveLength(1);
		expect(Object.fromEntries(requests[0]?.form ?? [])).toEqual({
			grant_type: "refresh_token",
			client_id: "oaiapp_saved",
			refresh_token: "refresh-secret-0",
			resource: "https://api.openai.com/v1",
		});
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toMatchObject({
			accessToken: token,
			refreshToken: `refresh-secret-${tokenCounter}`,
			idToken: "id-secret-0",
			expiresAt: now + 3600_000,
			earliestRefreshAt: (Math.floor(now / 1000) + 60) * 1000,
			savedAt: now,
			status: "signed-in",
		});
		expect(await auth.getAccessToken("chatgpt")).toBe(token);
		expect(requests).toHaveLength(1);
	});

	it("does not refresh before earliestRefreshAt", async () => {
		save(signedInAccount({ earliestRefreshAt: T0 + 3600_000 }));
		const auth = createAuth();
		now += 3600_000 - 1;
		expect(await auth.getAccessToken("chatgpt")).toBe("access-secret-0");
		expect(requests).toHaveLength(0);
	});

	it("refreshes once for concurrent calls", async () => {
		save();
		const auth = createAuth();
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		tokenHandler = async () => {
			await gate;
			return json(tokenResponse());
		};
		now += 3600_000;
		const calls = [
			auth.getAccessToken("chatgpt"),
			auth.getAccessToken("chatgpt"),
			auth.getAccessToken("chatgpt"),
		];
		release();
		const tokens = await Promise.all(calls);
		expect(new Set(tokens)).toEqual(new Set([`access-secret-${tokenCounter}`]));
		expect(requests).toHaveLength(1);
	});

	it.each([
		{ error: "invalid_grant" },
		{ error: "refresh_token_reused" },
		{ error: { code: "refresh_token_expired", message: "expired" } },
	])("marks the provider as needing sign-in on %j", async (body) => {
		save();
		const auth = createAuth();
		tokenHandler = () => json(body, 401);
		now += 3600_000;
		const error = await auth.getAccessToken("chatgpt").catch((e) => e);
		expect(error).toBeInstanceOf(ChatGptAuthError);
		expect(error.code).toBe("needs-sign-in");
		expectNoSecrets(error.message);
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toEqual({
			clientId: "oaiapp_saved",
			subject: "user-123",
			email: "user@example.com",
			status: "needs-sign-in",
		});
		expect(readFile()).not.toContain("secret");
		expect(auth.status("chatgpt")).toEqual({
			status: "needs-sign-in",
			email: "user@example.com",
			expiresAt: null,
		});
		const again = await auth.getAccessToken("chatgpt").catch((e) => e);
		expect(again.code).toBe("needs-sign-in");
		expect(requests).toHaveLength(1);
	});

	it.each([
		["a server error", () => json({ error: "server_error" }, 503)],
		[
			"a network error",
			() => {
				throw new TypeError("fetch failed");
			},
		],
		["an unknown client error", () => json({ error: "slow_down" }, 429)],
	])("keeps the tokens on %s", async (_, handler) => {
		const saved = signedInAccount();
		save(saved);
		const auth = createAuth();
		tokenHandler = handler;
		now += 3600_000;
		const error = await auth.getAccessToken("chatgpt").catch((e) => e);
		expect(error).toBeInstanceOf(ChatGptAuthError);
		expect(error.code).toBe("refresh-failed");
		expectNoSecrets(error.message);
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toEqual(saved);
		refreshOk();
		expect(await auth.getAccessToken("chatgpt")).toBe(
			`access-secret-${tokenCounter}`,
		);
	});

	it("refreshes after requestRefresh once earliestRefreshAt has passed", async () => {
		save();
		const auth = createAuth();
		refreshOk();
		auth.requestRefresh("chatgpt");
		expect(await auth.getAccessToken("chatgpt")).toBe("access-secret-0");
		expect(requests).toHaveLength(0);
		now += 60_000;
		const token = await auth.getAccessToken("chatgpt");
		expect(token).toBe(`access-secret-${tokenCounter}`);
		expect(requests).toHaveLength(1);
		now += 120_000;
		expect(await auth.getAccessToken("chatgpt")).toBe(token);
		expect(requests).toHaveLength(1);
	});

	it("reports signed-out and needs-sign-in providers", async () => {
		const auth = createAuth();
		const missing = await auth.getAccessToken("chatgpt").catch((e) => e);
		expect(missing).toBeInstanceOf(ChatGptAuthError);
		expect(missing.code).toBe("signed-out");
		save({ clientId: "oaiapp_saved" });
		expect((await auth.getAccessToken("chatgpt").catch((e) => e)).code).toBe(
			"signed-out",
		);
		save({ clientId: "oaiapp_saved", status: "needs-sign-in" });
		expect((await auth.getAccessToken("chatgpt").catch((e) => e)).code).toBe(
			"needs-sign-in",
		);
		expect(requests).toHaveLength(0);
	});
});

describe("logout and remove", () => {
	function save(): void {
		new ChatGptAuthFile(path, logger).set("chatgpt", signedInAccount());
	}

	it("revokes the refresh token and keeps the client id", async () => {
		save();
		const auth = createAuth();
		expect(await auth.logout("chatgpt")).toBe(true);
		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe(CHATGPT_REVOKE_URL);
		expect(Object.fromEntries(requests[0]?.form ?? [])).toEqual({
			token: "refresh-secret-0",
			token_type_hint: "refresh_token",
			client_id: "oaiapp_saved",
		});
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toEqual({
			clientId: "oaiapp_saved",
			subject: "user-123",
			email: "user@example.com",
		});
		expect(readFile()).not.toContain("secret");
		expect(auth.status("chatgpt")).toEqual({
			status: "signed-out",
			email: "user@example.com",
			expiresAt: null,
		});
		expect(startParams(auth).get("client_id")).toBe("oaiapp_saved");
		expect(await auth.logout("chatgpt")).toBe(true);
		expect(requests).toHaveLength(1);
	});

	it("retries transient revocation failures with backoff", async () => {
		save();
		const auth = createAuth();
		let calls = 0;
		revokeHandler = () => {
			calls++;
			if (calls === 1) throw new TypeError("fetch failed");
			if (calls === 2) return json({ error: "server_error" }, 502);
			return new Response(null, { status: 200 });
		};
		expect(await auth.logout("chatgpt")).toBe(true);
		expect(calls).toBe(3);
		expect(sleeps).toEqual([500, 1000]);
		expect(warnings).toEqual([]);
	});

	it("removes the tokens and warns when revocation keeps failing", async () => {
		save();
		const auth = createAuth();
		revokeHandler = () => json({ error: "server_error" }, 503);
		expect(await auth.logout("chatgpt")).toBe(false);
		expect(requests).toHaveLength(4);
		expect(sleeps).toEqual([500, 1000, 2000]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("chatgpt");
		expectNoSecrets(warnings[0] ?? "");
		expect(new ChatGptAuthFile(path, logger).get("chatgpt")).toEqual({
			clientId: "oaiapp_saved",
			subject: "user-123",
			email: "user@example.com",
		});
	});

	it("does not retry a client error", async () => {
		save();
		const auth = createAuth();
		revokeHandler = () => json({ error: "invalid_client" }, 400);
		expect(await auth.logout("chatgpt")).toBe(false);
		expect(requests).toHaveLength(1);
		expect(warnings).toHaveLength(1);
		expect(readFile()).not.toContain("secret");
	});

	it("revokes and removes the record", async () => {
		save();
		new ChatGptAuthFile(path, logger).set("other", { clientId: "oaiapp_o" });
		const auth = createAuth();
		const params = startParams(auth);
		expect(await auth.remove("chatgpt")).toBe(true);
		expect(requests).toHaveLength(1);
		expect(Object.fromEntries(requests[0]?.form ?? [])).toEqual({
			token: "refresh-secret-0",
			token_type_hint: "refresh_token",
			client_id: "oaiapp_saved",
		});
		const file = new ChatGptAuthFile(path, logger);
		expect(file.get("chatgpt")).toBeUndefined();
		expect(file.get("other")).toEqual({ clientId: "oaiapp_o" });
		expect(auth.status("chatgpt")).toEqual({
			status: "signed-out",
			email: null,
			expiresAt: null,
		});
		expect(
			await auth.handleCallback({
				code: "auth-code",
				state: params.get("state") ?? "",
			}),
		).toMatchObject({ ok: false, code: "invalid-state" });
	});

	it("waits for a running refresh before revoking", async () => {
		save();
		const auth = createAuth();
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		tokenHandler = async () => {
			await gate;
			return json(tokenResponse());
		};
		now += 3600_000;
		const refreshing = auth.getAccessToken("chatgpt");
		const loggingOut = auth.logout("chatgpt");
		release();
		await refreshing;
		await loggingOut;
		expect(requests.map((r) => r.url)).toEqual([
			CHATGPT_TOKEN_URL,
			CHATGPT_REVOKE_URL,
		]);
		expect(requests[1]?.form.get("token")).toBe(
			`refresh-secret-${tokenCounter}`,
		);
		expect(readFile()).not.toContain("secret");
	});
});

describe("app events", () => {
	const event: AppEvent = { type: "chatgpt", provider: "chatgpt" };

	function save(): void {
		new ChatGptAuthFile(path, logger).set("chatgpt", signedInAccount());
	}

	it("reports sign-ins and sign-outs once they are stored", async () => {
		const auth = createAuth();
		expect(await login(auth)).toMatchObject({ ok: true });
		expect(changes).toEqual([{ event, status: "signed-in" }]);
		await auth.logout("chatgpt");
		expect(changes.slice(1)).toEqual([{ event, status: "signed-out" }]);
		await auth.logout("chatgpt");
		expect(changes).toHaveLength(2);
		await auth.remove("chatgpt");
		expect(changes).toHaveLength(3);
		await auth.remove("chatgpt");
		expect(changes).toHaveLength(3);
	});

	it("reports a failed sign-in only if it dropped the previous one", async () => {
		const auth = createAuth();
		const failing = { idToken: { nonce: "wrong" } };
		expect(await login(auth, failing)).toMatchObject({ ok: false });
		expect(changes).toEqual([]);
		save();
		expect(await login(auth, failing)).toMatchObject({ ok: false });
		expect(changes).toEqual([{ event, status: "signed-out" }]);
	});

	it("reports a sign-in that is no longer valid, but not a refresh", async () => {
		save();
		const auth = createAuth();
		tokenHandler = () => json(tokenResponse());
		now += 3600_000;
		await auth.getAccessToken("chatgpt");
		expect(changes).toEqual([]);
		tokenHandler = () => json({ error: "invalid_grant" }, 400);
		now += 3600_000;
		await expect(auth.getAccessToken("chatgpt")).rejects.toThrow();
		expect(changes).toEqual([{ event, status: "needs-sign-in" }]);
	});
});
