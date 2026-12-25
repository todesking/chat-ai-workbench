import { createHash } from "node:crypto";
import {
	createRemoteJWKSet,
	customFetch,
	type JWTVerifyGetKey,
	errors as joseErrors,
	jwtVerify,
} from "jose";
import * as z from "zod";

const CHATGPT_ISSUER = "https://auth.openai.com";
export const CHATGPT_AUTHORIZE_URL =
	"https://auth.openai.com/api/accounts/authorize";
export const CHATGPT_TOKEN_URL =
	"https://auth.openai.com/api/accounts/oauth/token";
export const CHATGPT_REVOKE_URL =
	"https://auth.openai.com/api/accounts/oauth/revoke";
export const CHATGPT_JWKS_URL = "https://auth.openai.com/.well-known/jwks.json";
const CHATGPT_RESOURCE = "https://api.openai.com/v1";
const CHATGPT_SCOPES: readonly string[] = [
	"openid",
	"profile",
	"email",
	"offline_access",
	"resource.invoke",
	"chatgpt.tokens.use.direct",
];
export const CHATGPT_REQUIRED_SCOPE = "chatgpt.tokens.use.direct";
const CHATGPT_APP_NAME = "chat-ai-workbench";
export const CHATGPT_DYNAMIC_CLIENT_ID = "dynamic_agent_client";

const CHATGPT_REVOKE_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000];
const REQUEST_TIMEOUT_MS = 30_000;

const TokenResponseSchema = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	id_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
	earliest_refresh_at: z.number().optional(),
});

export type TokenResponse = z.infer<typeof TokenResponseSchema>;

const OAuthErrorSchema = z.object({
	error: z.union([
		z.string(),
		z.object({ code: z.string().optional() }).loose(),
	]),
});

export class OAuthRequestError extends Error {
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

export type IdTokenResult =
	| { ok: true; subject: string; email: string | undefined }
	| { ok: false; reason: string };

export type RevokeResult = { ok: true } | { ok: false; reason: string };

export type ChatGptOAuthClientOptions = {
	fetch?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	revokeRetryDelaysMs?: readonly number[];
};

function codeChallenge(verifier: string): string {
	return createHash("sha256").update(verifier).digest().toString("base64url");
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

export function authorizationUrl(request: {
	// Undefined to register a new client.
	clientId: string | undefined;
	hostId: string;
	redirectUri: string;
	state: string;
	nonce: string;
	verifier: string;
}): string {
	const params = new URLSearchParams({
		client_id: request.clientId ?? CHATGPT_DYNAMIC_CLIENT_ID,
		ext_agent_host_id: request.hostId,
		...(request.clientId === undefined
			? { agent_name_hint: CHATGPT_APP_NAME }
			: {}),
		response_type: "code",
		redirect_uri: request.redirectUri,
		scope: CHATGPT_SCOPES.join(" "),
		resource: CHATGPT_RESOURCE,
		state: request.state,
		nonce: request.nonce,
		code_challenge_method: "S256",
		code_challenge: codeChallenge(request.verifier),
	});
	return `${CHATGPT_AUTHORIZE_URL}?${params}`;
}

// Talks to OpenAI's authorization server and keeps no sign-in state. Tokens,
// codes and verifiers never appear in its errors and results.
export class ChatGptOAuthClient {
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #sleep: (ms: number) => Promise<void>;
	readonly #revokeRetryDelaysMs: readonly number[];
	readonly #jwks: JWTVerifyGetKey;

	constructor(options: ChatGptOAuthClientOptions) {
		const fetchImpl = options.fetch ?? globalThis.fetch;
		this.#fetch = fetchImpl;
		this.#now = options.now ?? Date.now;
		this.#sleep =
			options.sleep ??
			((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.#revokeRetryDelaysMs =
			options.revokeRetryDelaysMs ?? CHATGPT_REVOKE_RETRY_DELAYS_MS;
		this.#jwks = createRemoteJWKSet(new URL(CHATGPT_JWKS_URL), {
			[customFetch]: (url, init) => fetchImpl(url, init),
		});
	}

	// Rejects with OAuthRequestError if the request failed, and with another
	// error if the response is malformed. So does refresh().
	exchangeCode(request: {
		clientId: string;
		code: string;
		verifier: string;
		redirectUri: string;
	}): Promise<TokenResponse> {
		return this.#tokenRequest({
			grant_type: "authorization_code",
			client_id: request.clientId,
			code: request.code,
			code_verifier: request.verifier,
			redirect_uri: request.redirectUri,
			resource: CHATGPT_RESOURCE,
		});
	}

	refresh(request: {
		clientId: string;
		refreshToken: string;
	}): Promise<TokenResponse> {
		return this.#tokenRequest({
			grant_type: "refresh_token",
			client_id: request.clientId,
			refresh_token: request.refreshToken,
			resource: CHATGPT_RESOURCE,
		});
	}

	async verifyIdToken(
		idToken: string,
		expected: { clientId: string; nonce: string },
	): Promise<IdTokenResult> {
		try {
			const { payload } = await jwtVerify(idToken, this.#jwks, {
				issuer: CHATGPT_ISSUER,
				audience: expected.clientId,
				algorithms: ["RS256"],
				requiredClaims: ["exp", "sub", "nonce"],
				currentDate: new Date(this.#now()),
			});
			if (payload.nonce !== expected.nonce) {
				return { ok: false, reason: "nonce mismatch" };
			}
			if (typeof payload.sub !== "string" || payload.sub === "") {
				return { ok: false, reason: "missing subject" };
			}
			return {
				ok: true,
				subject: payload.sub,
				email: typeof payload.email === "string" ? payload.email : undefined,
			};
		} catch (error) {
			return {
				ok: false,
				reason:
					error instanceof joseErrors.JOSEError
						? error.message
						: "verification failed",
			};
		}
	}

	// Retries transient failures.
	async revoke(request: {
		clientId: string;
		refreshToken: string;
	}): Promise<RevokeResult> {
		const form = {
			token: request.refreshToken,
			token_type_hint: "refresh_token",
			client_id: request.clientId,
		};
		for (let attempt = 0; ; attempt++) {
			const error = await this.#revokeOnce(form);
			if (error === undefined) return { ok: true };
			const delay = this.#revokeRetryDelaysMs[attempt];
			if (!error.transient || delay === undefined) {
				return { ok: false, reason: error.message };
			}
			await this.#sleep(delay);
		}
	}

	async #revokeOnce(
		form: Record<string, string>,
	): Promise<OAuthRequestError | undefined> {
		try {
			const response = await this.#post(CHATGPT_REVOKE_URL, form);
			if (response.ok) return undefined;
			return new OAuthRequestError(
				response.status,
				await oauthErrorCode(response),
			);
		} catch (error) {
			return error instanceof OAuthRequestError
				? error
				: new OAuthRequestError(undefined, undefined);
		}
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
}
