import { describe, expect, it } from "vitest";
import {
	CHATGPT_USAGE_URL,
	describeChatGptStatus,
	generationErrorLinks,
} from "./chatgpt.ts";

describe("generationErrorLinks", () => {
	const usage = {
		kind: "external",
		label: "Check your ChatGPT usage",
		href: CHATGPT_USAGE_URL,
	};

	it("links to the usage page on a ChatGPT usage limit", () => {
		expect(
			generationErrorLinks(
				{ code: "quota_exceeded", message: "Limit reached" },
				"chatgpt",
			),
		).toEqual([usage]);
		// The provider may be gone; the message still tells.
		expect(
			generationErrorLinks(
				{ code: "quota_exceeded", message: `See ${CHATGPT_USAGE_URL}` },
				undefined,
			),
		).toEqual([usage]);
		expect(
			generationErrorLinks(
				{ code: "quota_exceeded", message: "Limit reached" },
				"openai",
			),
		).toEqual([]);
	});

	it("links to the provider settings when a ChatGPT sign-in fails", () => {
		expect(
			generationErrorLinks(
				{ code: "authentication_failed", message: "Sign in again" },
				"chatgpt",
			),
		).toEqual([{ kind: "provider-settings", label: "Open provider settings" }]);
		expect(
			generationErrorLinks(
				{ code: "authentication_failed", message: "Bad key" },
				"anthropic",
			),
		).toEqual([]);
		expect(
			generationErrorLinks(
				{ code: "provider_error", message: "Oops" },
				"chatgpt",
			),
		).toEqual([]);
	});
});

describe("describeChatGptStatus", () => {
	it("describes each state", () => {
		expect(
			describeChatGptStatus({
				status: "signed-out",
				email: null,
				expiresAt: null,
			}),
		).toBe("Not signed in");
		expect(
			describeChatGptStatus({
				status: "signed-in",
				email: "me@example.com",
				expiresAt: 1,
			}),
		).toBe("Signed in as me@example.com");
		expect(
			describeChatGptStatus({ status: "signed-in", email: null, expiresAt: 1 }),
		).toBe("Signed in");
		expect(
			describeChatGptStatus({
				status: "needs-sign-in",
				email: null,
				expiresAt: null,
			}),
		).toBe("Sign-in expired: sign in again");
	});
});
