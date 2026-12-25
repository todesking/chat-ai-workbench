import { randomBytes } from "node:crypto";
import type { ChatGptSignInStatus } from "@caw/shared";
import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Logger } from "../logger.ts";
import {
	type ChatGptAccount,
	ChatGptAuthFile,
	type ChatGptSignedInAccount,
} from "./auth-file.ts";
import {
	authorizationUrl,
	CHATGPT_DYNAMIC_CLIENT_ID,
	CHATGPT_REQUIRED_SCOPE,
	ChatGptOAuthClient,
	type ChatGptOAuthClientOptions,
	OAuthRequestError,
	type TokenResponse,
} from "./oauth-client.ts";

export const CHATGPT_LOGIN_TTL_MS = 10 * 60_000;
const CHATGPT_REFRESH_MARGIN_MS = 5 * 60_000;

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

export type ChatGptAuthOptions = ChatGptOAuthClientOptions & {
	path: string;
	logger: Logger;
	// Told about sign-ins, sign-outs and sign-ins that are no longer valid.
	events?: AppEventPublisher;
};

class LoginError extends Error {
	readonly code: ChatGptLoginErrorCode;

	constructor(code: ChatGptLoginErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

type PendingLogin = {
	provider: string;
	redirectUri: string;
	clientId: string;
	nonce: string;
	verifier: string;
	expiresAt: number;
};

type SignInTokens = TokenResponse & {
	refresh_token: string;
	id_token: string;
};

type Identity = { subject: string; email: string | undefined };

function randomToken(): string {
	return randomBytes(32).toString("base64url");
}

function splitScopes(scope: string | undefined): string[] | undefined {
	if (scope === undefined) return undefined;
	return scope.split(" ").filter((s) => s !== "");
}

function authorizationCode(
	params: ChatGptCallbackParams,
	expiresAt: number,
	now: number,
): string {
	if (now >= expiresAt) {
		throw new LoginError("expired-state", "The sign-in request has expired");
	}
	if (params.error !== undefined) {
		const description =
			params.error_description === undefined
				? ""
				: `: ${params.error_description}`;
		throw new LoginError(
			"authorization-denied",
			`Authorization failed (${params.error})${description}`,
		);
	}
	if (params.code === undefined || params.code === "") {
		throw new LoginError(
			"missing-code",
			"The callback has no authorization code",
		);
	}
	return params.code;
}

function grantedScopes(scope: string | undefined): string[] {
	const scopes = splitScopes(scope) ?? [];
	if (!scopes.includes(CHATGPT_REQUIRED_SCOPE)) {
		throw new LoginError(
			"missing-scope",
			`The ${CHATGPT_REQUIRED_SCOPE} scope was not granted`,
		);
	}
	return scopes;
}

function registrationOf(account: ChatGptAccount): ChatGptAccount {
	return {
		clientId: account.clientId,
		...(account.subject === undefined ? {} : { subject: account.subject }),
		...(account.email === undefined ? {} : { email: account.email }),
	};
}

// The ChatGPT sign-ins of the providers: logins in progress, stored tokens and
// their refreshes. Token values never appear in errors or logs.
export class ChatGptAuth {
	readonly #file: ChatGptAuthFile;
	readonly #logger: Logger;
	readonly #client: ChatGptOAuthClient;
	readonly #now: () => number;
	readonly #events: AppEventPublisher | undefined;
	readonly #pending = new Map<string, PendingLogin>();
	readonly #refreshing = new Map<string, Promise<string>>();
	readonly #refreshRequested = new Set<string>();

	constructor(options: ChatGptAuthOptions) {
		this.#file = new ChatGptAuthFile(options.path, options.logger);
		this.#logger = options.logger;
		this.#client = new ChatGptOAuthClient(options);
		this.#now = options.now ?? Date.now;
		this.#events = options.events;
	}

	startLogin(provider: string, redirectUri: string): ChatGptLoginStart {
		const now = this.#now();
		this.#prunePending(now);
		const hostId = this.#file.hostId();
		const savedClientId = this.#file.get(provider)?.clientId;
		const state = randomToken();
		const nonce = randomToken();
		const verifier = randomToken();
		const expiresAt = now + CHATGPT_LOGIN_TTL_MS;
		this.#pending.set(state, {
			provider,
			redirectUri,
			clientId: savedClientId ?? CHATGPT_DYNAMIC_CLIENT_ID,
			nonce,
			verifier,
			expiresAt,
		});
		return {
			authorizationUrl: authorizationUrl({
				clientId: savedClientId,
				hostId,
				redirectUri,
				state,
				nonce,
				verifier,
			}),
			state,
			expiresAt,
		};
	}

	async handleCallback(
		params: ChatGptCallbackParams,
	): Promise<ChatGptCallbackResult> {
		const now = this.#now();
		const pending = this.#takePending(params.state, now);
		if (pending === undefined) {
			return {
				ok: false,
				provider: null,
				code: "invalid-state",
				message: "Unknown or already used sign-in request",
			};
		}
		const { provider } = pending;
		try {
			const code = authorizationCode(params, pending.expiresAt, now);
			const clientId = params.client_id || pending.clientId;
			// Before the exchange, so that a retry reuses the registration.
			if (params.client_id) this.#saveClientId(provider, params.client_id);
			const tokens = await this.#exchangeCode(pending, clientId, code);
			const identity = await this.#verifyIdToken(
				tokens.id_token,
				clientId,
				pending.nonce,
			);
			const scopes = grantedScopes(tokens.scope ?? params.scope);
			this.#saveSignIn(provider, clientId, tokens, identity, scopes);
			return { ok: true, provider };
		} catch (error) {
			if (!(error instanceof LoginError)) throw error;
			return {
				ok: false,
				provider,
				code: error.code,
				message: error.message,
			};
		}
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

	// A state can be used only once, whatever comes of it.
	#takePending(
		state: string | undefined,
		now: number,
	): PendingLogin | undefined {
		const pending = state === undefined ? undefined : this.#pending.get(state);
		if (state !== undefined) this.#pending.delete(state);
		this.#prunePending(now);
		return pending;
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

	async #exchangeCode(
		pending: PendingLogin,
		clientId: string,
		code: string,
	): Promise<SignInTokens> {
		let tokens: TokenResponse;
		try {
			tokens = await this.#client.exchangeCode({
				clientId,
				code,
				verifier: pending.verifier,
				redirectUri: pending.redirectUri,
			});
		} catch (error) {
			if (error instanceof OAuthRequestError) {
				throw new LoginError(
					"token-exchange-failed",
					`Token exchange failed: ${error.message}`,
				);
			}
			throw new LoginError(
				"invalid-token-response",
				"The token endpoint returned an unexpected response",
			);
		}
		const { refresh_token, id_token } = tokens;
		if (refresh_token === undefined || id_token === undefined) {
			throw new LoginError(
				"invalid-token-response",
				"The token response lacks a refresh token or an ID token",
			);
		}
		return { ...tokens, refresh_token, id_token };
	}

	async #verifyIdToken(
		idToken: string,
		clientId: string,
		nonce: string,
	): Promise<Identity> {
		const result = await this.#client.verifyIdToken(idToken, {
			clientId,
			nonce,
		});
		if (!result.ok) {
			throw new LoginError(
				"invalid-id-token",
				`Invalid ID token: ${result.reason}`,
			);
		}
		return result;
	}

	#saveSignIn(
		provider: string,
		clientId: string,
		tokens: SignInTokens,
		{ subject, email }: Identity,
		scopes: string[],
	): void {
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
			tokens = await this.#client.refresh(account);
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

	async #revokeStored(provider: string): Promise<boolean> {
		await this.#refreshing.get(provider)?.catch(() => undefined);
		const account = this.#file.get(provider);
		if (account?.status !== "signed-in") return true;
		const result = await this.#client.revoke(account);
		if (result.ok) return true;
		this.#logger.warn(
			`Failed to revoke the ChatGPT refresh token for provider "${provider}" (${result.reason}); the tokens were removed locally`,
		);
		return false;
	}
}
