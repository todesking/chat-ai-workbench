import type { ChatGptCallbackParams, Logger } from "@caw/core";
import type { Handler } from "hono";
import type { ChatGptAuthApi } from "./router.ts";

const CALLBACK_PARAMS = [
	"code",
	"state",
	"scope",
	"client_id",
	"error",
	"error_description",
] as const;

const HEADERS = {
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
	"content-security-policy": "default-src 'none'",
};

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function page(title: string, paragraphs: string[]): string {
	const body = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${body}
</body>
</html>
`;
}

// The redirect target of the ChatGPT sign-in, reached by a browser
// navigation. The page never contains the authorization code or tokens.
export function chatgptCallback(auth: ChatGptAuthApi, logger: Logger): Handler {
	return async (c) => {
		const params: ChatGptCallbackParams = {};
		for (const key of CALLBACK_PARAMS) {
			const value = c.req.query(key);
			if (value !== undefined) params[key] = value;
		}
		const result = await auth.handleCallback(params);
		if (result.ok) {
			return c.html(
				page("Signed in to ChatGPT", [
					"Signed in to ChatGPT. You can close this tab.",
				]),
				200,
				HEADERS,
			);
		}
		const provider =
			result.provider === null ? "" : ` for provider "${result.provider}"`;
		logger.warn(
			`ChatGPT sign-in failed${provider} (${result.code}): ${result.message}`,
		);
		return c.html(
			page("ChatGPT sign-in failed", [
				result.message,
				"Start the sign-in again from Settings → Providers.",
			]),
			400,
			HEADERS,
		);
	};
}
