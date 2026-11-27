import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import * as z from "zod";
import { isErrnoException, writeFileAtomic } from "../fs-util.ts";
import type { Logger } from "../logger.ts";

export const CHATGPT_AUTH_FILE_MODE = 0o600;

const registration = {
	clientId: z.string().min(1),
	subject: z.string().optional(),
	email: z.string().optional(),
};

export const ChatGptSignedInAccountSchema = z.object({
	...registration,
	status: z.literal("signed-in"),
	subject: z.string(),
	idToken: z.string(),
	accessToken: z.string(),
	refreshToken: z.string(),
	expiresAt: z.number(),
	earliestRefreshAt: z.number(),
	scopes: z.array(z.string()),
	savedAt: z.number(),
});

const NeedsSignInAccountSchema = z.object({
	...registration,
	status: z.literal("needs-sign-in"),
});

// A registration without tokens (after sign-out, or a client id saved
// before the token exchange).
const SignedOutAccountSchema = z.strictObject({
	...registration,
	status: z.undefined().optional(),
});

export const ChatGptAccountSchema = z.union([
	ChatGptSignedInAccountSchema,
	NeedsSignInAccountSchema,
	SignedOutAccountSchema,
]);

export const ChatGptAuthStateSchema = z.object({
	hostId: z.string().min(1).optional(),
	providers: z.record(z.string(), ChatGptAccountSchema),
});

export type ChatGptSignedInAccount = z.infer<
	typeof ChatGptSignedInAccountSchema
>;
export type ChatGptAccount = z.infer<typeof ChatGptAccountSchema>;
export type ChatGptAuthState = z.infer<typeof ChatGptAuthStateSchema>;

export function newHostId(): string {
	return `urn:uuid:${randomUUID()}`;
}

export class ChatGptAuthFile {
	readonly path: string;
	readonly #logger: Logger;
	#warnedInvalid = false;
	#warnedMode: number | undefined;

	constructor(path: string, logger: Logger) {
		this.path = path;
		this.#logger = logger;
	}

	read(): ChatGptAuthState {
		let raw: string;
		try {
			raw = readFileSync(this.path, "utf8");
		} catch (error) {
			if (isErrnoException(error) && error.code === "ENOENT") {
				return { providers: {} };
			}
			throw error;
		}
		this.#checkMode();
		const state = this.#parse(raw);
		if (state === undefined) return { providers: {} };
		this.#warnedInvalid = false;
		return state;
	}

	hostId(): string {
		const state = this.read();
		if (state.hostId !== undefined) return state.hostId;
		const hostId = newHostId();
		this.#write({ ...state, hostId });
		return hostId;
	}

	get(provider: string): ChatGptAccount | undefined {
		const { providers } = this.read();
		return Object.hasOwn(providers, provider) ? providers[provider] : undefined;
	}

	set(provider: string, account: ChatGptAccount): void {
		const state = this.read();
		this.#write({
			...state,
			providers: { ...state.providers, [provider]: account },
		});
	}

	delete(provider: string): boolean {
		const state = this.read();
		if (!Object.hasOwn(state.providers, provider)) return false;
		const providers = { ...state.providers };
		delete providers[provider];
		this.#write({ ...state, providers });
		return true;
	}

	#parse(raw: string): ChatGptAuthState | undefined {
		let json: unknown;
		try {
			json = JSON.parse(raw);
		} catch {
			// The parser's message quotes the input, which would leak tokens.
			this.#warnInvalid("not valid JSON");
			return undefined;
		}
		const result = ChatGptAuthStateSchema.safeParse(json);
		if (!result.success) {
			const paths = result.error.issues
				.map((issue) => issue.path.join(".") || "(root)")
				.join(", ");
			this.#warnInvalid(`unexpected content at ${paths}`);
			return undefined;
		}
		return result.data;
	}

	#warnInvalid(reason: string): void {
		if (this.#warnedInvalid) return;
		this.#warnedInvalid = true;
		this.#logger.warn(
			`Ignoring ${this.path} (${reason}); ChatGPT sign-ins are treated as empty`,
		);
	}

	#write(state: ChatGptAuthState): void {
		writeFileAtomic(this.path, `${JSON.stringify(state, null, 2)}\n`, {
			mode: CHATGPT_AUTH_FILE_MODE,
		});
	}

	#checkMode(): void {
		const mode = statSync(this.path).mode & 0o777;
		if ((mode & ~CHATGPT_AUTH_FILE_MODE) === 0) {
			this.#warnedMode = undefined;
			return;
		}
		if (this.#warnedMode === mode) return;
		this.#warnedMode = mode;
		this.#logger.warn(
			`${this.path} has permissions ${mode.toString(8).padStart(3, "0")}; expected 600 or stricter`,
		);
	}
}
