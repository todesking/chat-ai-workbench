import { createHash, randomBytes } from "node:crypto";
import {
	createRemoteJWKSet,
	customFetch,
	type JWTVerifyGetKey,
	errors as joseErrors,
	jwtVerify,
} from "jose";
import * as z from "zod";
import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Logger } from "../logger.ts";
import {
	type ChatGptAccount,
	ChatGptAuthFile,
	type ChatGptSignedInAccount,
} from "./auth-file.ts";

export const CHATGPT_ISSUER = "https://auth.openai.com";
export const CHATGPT_AUTHORIZE_URL =
	"https://auth.openai.com/api/accounts/authorize";
export const CHATGPT_TOKEN_URL =
	"https://auth.openai.com/api/accounts/oauth/token";
export const CHATGPT_REVOKE_URL =
	"https://auth.openai.com/api/accounts/oauth/revoke";
export const CHATGPT_JWKS_URL = "https://auth.openai.com/.well-known/jwks.json";
export const CHATGPT_RESOURCE = "https://api.openai.com/v1";
export const CHATGPT_SCOPES: readonly string[] = [
	"openid",
	"profile",
	"email",
	"offline_access",
	"resource.invoke",
	"chatgpt.tokens.use.direct",
];
export const CHATGPT_REQUIRED_SCOPE = "chatgpt.tokens.use.direct";
export const CHATGPT_APP_NAME = "chat-ai-workbench";
export const CHATGPT_DYNAMIC_CLIENT_ID = "dynamic_agent_client";

export const CHATGPT_LOGIN_TTL_MS = 10 * 60_000;
export const CHATGPT_REFRESH_MARGIN_MS = 5 * 60_000;
export const CHATGPT_REVOKE_RETRY_DELAYS_MS: readonly number[] = [
	500, 1_000, 2_000,
];
const REQUEST_TIMEOUT_MS = 30_000;

const TERMINAL_REFRESH_ERRORS = new Set([
	"invalid_grant",
	"invalid_refresh_token",
	"token_expired",
	"refresh_token_expired",
	"refresh_token_invalidated",
	"refresh_token_reused",
]);

export type ChatGptAuthErrorCode =
	| "signed-out"
	| "needs-sign-in"
	| "refresh-failed";

export class ChatGptAuthError extends Error {
	override name = "ChatGptAuthError";
	readonly code: ChatGptAuthErrorCode;
	// Why a refresh failed, without the provider's name.
	readonly reason: string | undefined;

	constructor(code: ChatGptAuthErrorCode, message: string, reason?: string) {
		super(message);
		this.code = code;
		this.reason = reason;
	}
}

export type ChatGptLoginErrorCode =
	| "invalid-state"
	| "expired-state"
	| "authorization-denied"
	| "missing-code"
	| "token-exchange-failed"
	| "invalid-token-response"
	| "invalid-id-token"
	| "missing-scope";

export type ChatGptCallbackParams = {
	code?: string;
	state?: string;
	scope?: string;
	client_id?: string;
	error?: string;
	error_description?: string;
};

export type ChatGptCallbackResult =
	| { ok: true; provider: string }
	| {
			ok: false;
			provider: string | null;
			code: ChatGptLoginErrorCode;
			message: string;
	  };

export type ChatGptLoginStart = {
	authorizationUrl: string;
	state: string;
	expiresAt: number;
};

export type ChatGptSignInStatus = {
	status: "signed-out" | "signed-in" | "needs-sign-in";
	email: string | null;
	expiresAt: number | null;
};

export type ChatGptAuthOptions = {
	path: string;
	logger: Logger;
	fetch?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	revokeRetryDelaysMs?: readonly number[];
	// Told about sign-ins, sign-outs and sign-ins that are no longer valid.
	events?: AppEventPublisher;
};

type PendingLogin = {
	provider: string;
	redirectUri: string;
	clientId: string;
	nonce: string;
	verifier: string;
	expiresAt: number;
};

const TokenResponseSchema = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	id_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
	earliest_refresh_at: z.number().optional(),
});

type TokenResponse = z.infer<typeof TokenResponseSchema>;

const OAuthErrorSchema = z.object({
	error: z.union([
		z.string(),
		z.object({ code: z.string().optional() }).loose(),
	]),
});

class OAuthRequestError extends Error {
	readonly status: number | undefined;
	readonly oauthError: string | undefined;

	constructor(status: number | undefined, oauthError: string | undefined) {
		super(
			status === undefined
				? "network error"
				: `HTTP ${status}${oauthError === undefined ? "" : ` (${oauthError})`}`,
		);
		this.status = status;
		this.oauthError = oauthError;
	}

	get transient(): boolean {
		return this.status === undefined || this.status >= 500;
	}
}

function base64url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

function codeChallenge(verifier: string): string {
	return base64url(createHash("sha256").update(verifier).digest());
}

function splitScopes(scope: string | undefined): string[] | undefined {
	if (scope === undefined) return undefined;
	return scope.split(" ").filter((s) => s !== "");
}

async function oauthErrorCode(response: Response): Promise<string | undefined> {
	let json: unknown;
	try {
		json = await response.json();
	} catch {
		return undefined;
	}
	const parsed = OAuthErrorSchema.safeParse(json);
	if (!parsed.success) return undefined;
	const { error } = parsed.data;
	return typeof error === "string" ? error : error.code;
}

function idTokenErrorMessage(error: unknown): string {
	if (error instanceof joseErrors.JOSEError) return error.message;
	return "verification failed";
}

function registrationOf(account: ChatGptAccount): ChatGptAccount {
	return {
		clientId: account.clientId,
		...(account.subject === undefined ? {} : { subject: account.subject }),
		...(account.email === undefined ? {} : { email: account.email }),
	};
}

// Sign in with ChatGPT: login (authorization code + PKCE), ID token
// verification, token refresh and revocation. Token values never appear in
// errors or logs.
export class ChatGptAuth {
	readonly #file: ChatGptAuthFile;
	readonly #logger: Logger;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #sleep: (ms: number) => Promise<void>;
	readonly #revokeRetryDelaysMs: readonly number[];
	readonly #jwks: JWTVerifyGetKey;
	readonly #events: AppEventPublisher | undefined;
	readonly #pending = new Map<string, PendingLogin>();
	readonly #refreshing = new Map<string, Promise<string>>();
	readonly #refreshRequested = new Set<string>();

	constructor(options: ChatGptAuthOptions) {
		this.#file = new ChatGptAuthFile(options.path, options.logger);
		this.#logger = options.logger;
		const fetchImpl = options.fetch ?? globalThis.fetch;
		this.#fetch = fetchImpl;
		this.#now = options.now ?? Date.now;
		this.#sleep =
			options.sleep ??
			((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.#revokeRetryDelaysMs =
			options.revokeRetryDelaysMs ?? CHATGPT_REVOKE_RETRY_DELAYS_MS;
		this.#events = options.events;
		this.#jwks = createRemoteJWKSet(new URL(CHATGPT_JWKS_URL), {
			[customFetch]: (url, init) => fetchImpl(url, init),
		});
	}

	startLogin(provider: string, redirectUri: string): ChatGptLoginStart {
		const now = this.#now();
		this.#prunePending(now);
		const hostId = this.#file.hostId();
		const savedClientId = this.#file.get(provider)?.clientId;
		const clientId = savedClientId ?? CHATGPT_DYNAMIC_CLIENT_ID;
		const state = base64url(randomBytes(32));
		const nonce = base64url(randomBytes(32));
		const verifier = base64url(randomBytes(32));
		const expiresAt = now + CHATGPT_LOGIN_TTL_MS;
		this.#pending.set(state, {
			provider,
			redirectUri,
			clientId,
			nonce,
			verifier,
			expiresAt,
		});
		const params = new URLSearchParams({
			client_id: clientId,
			ext_agent_host_id: hostId,
			...(savedClientId === undefined
				? { agent_name_hint: CHATGPT_APP_NAME }
				: {}),
			response_type: "code",
			redirect_uri: redirectUri,
			scope: CHATGPT_SCOPES.join(" "),
			resource: CHATGPT_RESOURCE,
			state,
			nonce,
			code_challenge_method: "S256",
			code_challenge: codeChallenge(verifier),
		});
		return {
			authorizationUrl: `${CHATGPT_AUTHORIZE_URL}?${params}`,
			state,
			expiresAt,
		};
	}

	async handleCallback(
		params: ChatGptCallbackParams,
	): Promise<ChatGptCallbackResult> {
		const now = this.#now();
		const pending =
			params.state === undefined ? undefined : this.#pending.get(params.state);
		if (params.state !== undefined) this.#pending.delete(params.state);
		this.#prunePending(now);
		if (pending === undefined) {
			return {
				ok: false,
				provider: null,
				code: "invalid-state",
				message: "Unknown or already used sign-in request",
			};
		}
		const { provider } = pending;
		const fail = (
			code: ChatGptLoginErrorCode,
			message: string,
		): ChatGptCallbackResult => ({ ok: false, provider, code, message });
		if (now >= pending.expiresAt) {
			return fail("expired-state", "The sign-in request has expired");
		}
		if (params.error !== undefined) {
			const description =
				params.error_description === undefined
					? ""
					: `: ${params.error_description}`;
			return fail(
				"authorization-denied",
				`Authorization failed (${params.error})${description}`,
			);
		}
		if (params.code === undefined || params.code === "") {
			return fail("missing-code", "The callback has no authorization code");
		}
		const clientId = params.client_id || pending.clientId;
		if (params.client_id) this.#saveClientId(provider, params.client_id);

		let tokens: TokenResponse;
		try {
			tokens = await this.#tokenRequest({
				grant_type: "authorization_code",
				client_id: clientId,
				code: params.code,
				code_verifier: pending.verifier,
				redirect_uri: pending.redirectUri,
				resource: CHATGPT_RESOURCE,
			});
		} catch (error) {
			if (error instanceof OAuthRequestError) {
				return fail(
					"token-exchange-failed",
					`Token exchange failed: ${error.message}`,
				);
			}
			return fail(
				"invalid-token-response",
				"The token endpoint returned an unexpected response",
			);
		}
		if (tokens.refresh_token === undefined || tokens.id_token === undefined) {
			return fail(
				"invalid-token-response",
				"The token response lacks a refresh token or an ID token",
			);
		}

		let subject: string;
		let email: string | undefined;
		try {
			const { payload } = await jwtVerify(tokens.id_token, this.#jwks, {
				issuer: CHATGPT_ISSUER,
				audience: clientId,
				algorithms: ["RS256"],
				requiredClaims: ["exp", "sub", "nonce"],
				currentDate: new Date(this.#now()),
			});
			if (payload.nonce !== pending.nonce) {
				return fail("invalid-id-token", "Invalid ID token: nonce mismatch");
			}
			if (typeof payload.sub !== "string" || payload.sub === "") {
				return fail("invalid-id-token", "Invalid ID token: missing subject");
			}
			subject = payload.sub;
			email = typeof payload.email === "string" ? payload.email : undefined;
		} catch (error) {
			return fail(
				"invalid-id-token",
				`Invalid ID token: ${idTokenErrorMessage(error)}`,
			);
		}

		const scopes = splitScopes(tokens.scope ?? params.scope) ?? [];
		if (!scopes.includes(CHATGPT_REQUIRED_SCOPE)) {
			return fail(
				"missing-scope",
				`The ${CHATGPT_REQUIRED_SCOPE} scope was not granted`,
			);
		}

		const savedAt = this.#now();
		this.#file.set(provider, {
			clientId,
			subject,
			...(email === undefined ? {} : { email }),
			idToken: tokens.id_token,
			accessToken: tokens.access_token,
			refreshToken: tokens.refresh_token,
			expiresAt: savedAt + tokens.expires_in * 1000,
			earliestRefreshAt: (tokens.earliest_refresh_at ?? 0) * 1000,
			scopes,
			savedAt,
			status: "signed-in",
		});
		this.#refreshRequested.delete(provider);
		this.#signInChanged(provider);
		return { ok: true, provider };
	}

	getAccessToken(provider: string): Promise<string> {
		const inflight = this.#refreshing.get(provider);
		if (inflight !== undefined) return inflight;
		let account: ChatGptSignedInAccount;
		try {
			account = this.#signedIn(provider);
		} catch (error) {
			return Promise.reject(error);
		}
		const now = this.#now();
		const due =
			now >= account.expiresAt - CHATGPT_REFRESH_MARGIN_MS ||
			this.#refreshRequested.has(provider);
		if (!due || now < account.earliestRefreshAt) {
			return Promise.resolve(account.accessToken);
		}
		const promise = this.#refresh(provider, account).finally(() => {
			this.#refreshing.delete(provider);
		});
		this.#refreshing.set(provider, promise);
		return promise;
	}

	// Call after a request fails with an authentication error: the next
	// getAccessToken() refreshes once earliestRefreshAt has passed.
	requestRefresh(provider: string): void {
		this.#refreshRequested.add(provider);
	}

	// Revokes the refresh token and drops the tokens, keeping the client id so
	// that the next sign-in reuses the registration. Resolves to whether the
	// revocation succeeded (true when there was nothing to revoke).
	async logout(provider: string): Promise<boolean> {
		const revoked = await this.#revokeStored(provider);
		const account = this.#file.get(provider);
		if (account !== undefined && account.status !== undefined) {
			this.#file.set(provider, registrationOf(account));
			this.#signInChanged(provider);
		}
		this.#refreshRequested.delete(provider);
		return revoked;
	}

	// Revokes the refresh token and removes the provider's record.
	async remove(provider: string): Promise<boolean> {
		const revoked = await this.#revokeStored(provider);
		const removed = this.#file.delete(provider);
		this.#refreshRequested.delete(provider);
		for (const [state, pending] of this.#pending) {
			if (pending.provider === provider) this.#pending.delete(state);
		}
		if (removed) this.#signInChanged(provider);
		return revoked;
	}

	status(provider: string): ChatGptSignInStatus {
		const account = this.#file.get(provider);
		if (account === undefined) {
			return { status: "signed-out", email: null, expiresAt: null };
		}
		const email = account.email ?? null;
		if (account.status === "signed-in") {
			return { status: "signed-in", email, expiresAt: account.expiresAt };
		}
		return {
			status: account.status ?? "signed-out",
			email,
			expiresAt: null,
		};
	}

	#prunePending(now: number): void {
		for (const [state, pending] of this.#pending) {
			if (now >= pending.expiresAt) this.#pending.delete(state);
		}
	}

	#saveClientId(provider: string, clientId: string): void {
		const account = this.#file.get(provider);
		if (account?.clientId === clientId) return;
		this.#file.set(provider, { clientId });
		// A new registration drops the tokens of the previous one.
		if (account?.status !== undefined) this.#signInChanged(provider);
	}

	#signInChanged(provider: string): void {
		this.#events?.publish({ type: "chatgpt", provider });
	}

	#signedIn(provider: string): ChatGptSignedInAccount {
		const account = this.#file.get(provider);
		if (account?.status === "signed-in") return account;
		if (account?.status === "needs-sign-in") {
			throw new ChatGptAuthError(
				"needs-sign-in",
				`The ChatGPT sign-in for provider "${provider}" has expired; sign in again`,
			);
		}
		throw new ChatGptAuthError(
			"signed-out",
			`Provider "${provider}" is not signed in to ChatGPT; sign in first`,
		);
	}

	async #refresh(
		provider: string,
		account: ChatGptSignedInAccount,
	): Promise<string> {
		let tokens: TokenResponse;
		try {
			tokens = await this.#tokenRequest({
				grant_type: "refresh_token",
				client_id: account.clientId,
				refresh_token: account.refreshToken,
				resource: CHATGPT_RESOURCE,
			});
		} catch (error) {
			const terminal =
				error instanceof OAuthRequestError &&
				error.oauthError !== undefined &&
				TERMINAL_REFRESH_ERRORS.has(error.oauthError);
			if (terminal && this.#isCurrent(provider, account)) {
				this.#file.set(provider, {
					...registrationOf(account),
					status: "needs-sign-in",
				});
				this.#refreshRequested.delete(provider);
				this.#signInChanged(provider);
				throw new ChatGptAuthError(
					"needs-sign-in",
					`The ChatGPT sign-in for provider "${provider}" is no longer valid (${error.message}); sign in again`,
				);
			}
			const reason =
				error instanceof OAuthRequestError
					? error.message
					: "unexpected response";
			throw new ChatGptAuthError(
				"refresh-failed",
				`Failed to refresh the ChatGPT access token for provider "${provider}": ${reason}`,
				reason,
			);
		}
		// A sign-in or sign-out that finished meanwhile wins.
		if (!this.#isCurrent(provider, account)) {
			return this.#signedIn(provider).accessToken;
		}
		const now = this.#now();
		this.#file.set(provider, {
			...account,
			idToken: tokens.id_token ?? account.idToken,
			accessToken: tokens.access_token,
			refreshToken: tokens.refresh_token ?? account.refreshToken,
			expiresAt: now + tokens.expires_in * 1000,
			earliestRefreshAt: (tokens.earliest_refresh_at ?? 0) * 1000,
			scopes: splitScopes(tokens.scope) ?? account.scopes,
			savedAt: now,
		});
		this.#refreshRequested.delete(provider);
		return tokens.access_token;
	}

	#isCurrent(provider: string, account: ChatGptSignedInAccount): boolean {
		const current = this.#file.get(provider);
		return (
			current?.status === "signed-in" &&
			current.refreshToken === account.refreshToken
		);
	}

	async #tokenRequest(form: Record<string, string>): Promise<TokenResponse> {
		const response = await this.#post(CHATGPT_TOKEN_URL, form);
		if (!response.ok) {
			throw new OAuthRequestError(
				response.status,
				await oauthErrorCode(response),
			);
		}
		const parsed = TokenResponseSchema.safeParse(
			await response.json().catch(() => undefined),
		);
		if (!parsed.success) throw new Error("Unexpected token response");
		return parsed.data;
	}

	async #post(url: string, form: Record<string, string>): Promise<Response> {
		try {
			return await this.#fetch(url, {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					accept: "application/json",
				},
				body: new URLSearchParams(form).toString(),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch {
			throw new OAuthRequestError(undefined, undefined);
		}
	}

	async #revokeStored(provider: string): Promise<boolean> {
		await this.#refreshing.get(provider)?.catch(() => undefined);
		const account = this.#file.get(provider);
		if (account?.status !== "signed-in") return true;
		return this.#revoke(provider, account);
	}

	async #revoke(
		provider: string,
		account: ChatGptSignedInAccount,
	): Promise<boolean> {
		const form = {
			token: account.refreshToken,
			token_type_hint: "refresh_token",
			client_id: account.clientId,
		};
		let lastError: OAuthRequestError | undefined;
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await this.#post(CHATGPT_REVOKE_URL, form);
				if (response.ok) return true;
				lastError = new OAuthRequestError(
					response.status,
					await oauthErrorCode(response),
				);
			} catch (error) {
				lastError =
					error instanceof OAuthRequestError
						? error
						: new OAuthRequestError(undefined, undefined);
			}
			const delay = this.#revokeRetryDelaysMs[attempt];
			if (!lastError.transient || delay === undefined) break;
			await this.#sleep(delay);
		}
		this.#logger.warn(
			`Failed to revoke the ChatGPT refresh token for provider "${provider}" (${lastError.message}); the tokens were removed locally`,
		);
		return false;
	}
}
