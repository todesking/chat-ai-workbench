import type {
	ChatGptStatus,
	GenerationError,
	ProviderType,
} from "./api-types.ts";

export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

// How often the sign-in state is fetched while waiting for the sign-in tab.
export const CHATGPT_SIGN_IN_POLL_MS = 2000;

export function describeChatGptStatus(status: ChatGptStatus): string {
	switch (status.status) {
		case "signed-out":
			return "Not signed in";
		case "signed-in":
			return status.email === null
				? "Signed in"
				: `Signed in as ${status.email}`;
		case "needs-sign-in":
			return "Sign-in expired: sign in again";
	}
}

export type ErrorLink =
	| { kind: "external"; label: string; href: string }
	| { kind: "provider-settings"; label: string };

// Links that help with a failed generation. `providerType` is undefined when
// the provider is unknown (e.g. deleted since).
export function generationErrorLinks(
	error: Pick<GenerationError, "code" | "message">,
	providerType: ProviderType | undefined,
): ErrorLink[] {
	const chatgpt = providerType === "chatgpt";
	if (
		error.code === "quota_exceeded" &&
		(chatgpt || error.message.includes(CHATGPT_USAGE_URL))
	) {
		return [
			{
				kind: "external",
				label: "Check your ChatGPT usage",
				href: CHATGPT_USAGE_URL,
			},
		];
	}
	if (error.code === "authentication_failed" && chatgpt) {
		return [{ kind: "provider-settings", label: "Open provider settings" }];
	}
	return [];
}
