import { ChatGptLoginSchema, ChatGptStatusSchema } from "@caw/shared";
import { createRoute } from "@hono/zod-openapi";
import { ApiError, notFound } from "../errors.ts";
import { ProviderIdParamSchema } from "../params.ts";
import {
	type AppDeps,
	createRouter,
	errorResponses,
	type ProvidersApi,
	type RouteErrors,
} from "../router.ts";

export const CHATGPT_CALLBACK_PATH = "/auth/callback";

const notChatGptDescription =
	"404 if the provider does not exist, 400 (`invalid_provider_type`) if it is not of type `chatgpt`.";

const CHATGPT_PROVIDER_ERRORS = {
	400: ["invalid_provider_type"],
	404: ["not_found"],
} as const satisfies RouteErrors;

const statusRoute = createRoute({
	method: "get",
	path: "/providers/{id}/chatgpt",
	tags: ["providers"],
	summary: "Get the ChatGPT sign-in state of a chatgpt provider",
	description: `Token values are never returned. ${notChatGptDescription}`,
	request: { params: ProviderIdParamSchema },
	responses: {
		200: {
			description: "The sign-in state",
			content: { "application/json": { schema: ChatGptStatusSchema } },
		},
		...errorResponses(CHATGPT_PROVIDER_ERRORS),
	},
});

const loginRoute = createRoute({
	method: "post",
	path: "/providers/{id}/chatgpt/login",
	tags: ["providers"],
	summary: "Start signing in to ChatGPT",
	description: `Returns the authorization URL to open in the browser. After the user approves, ChatGPT redirects to \`http://127.0.0.1:<port>${CHATGPT_CALLBACK_PATH}\`, which completes the sign-in; poll the sign-in state to see the result. ${notChatGptDescription}`,
	request: { params: ProviderIdParamSchema },
	responses: {
		200: {
			description: "The sign-in request",
			content: { "application/json": { schema: ChatGptLoginSchema } },
		},
		...errorResponses(CHATGPT_PROVIDER_ERRORS),
	},
});

const logoutRoute = createRoute({
	method: "post",
	path: "/providers/{id}/chatgpt/logout",
	tags: ["providers"],
	summary: "Sign out of ChatGPT",
	description: `Revokes the refresh token and removes the tokens. If the revocation fails, the tokens are removed anyway. ${notChatGptDescription}`,
	request: { params: ProviderIdParamSchema },
	responses: {
		200: {
			description: "The new sign-in state",
			content: { "application/json": { schema: ChatGptStatusSchema } },
		},
		...errorResponses(CHATGPT_PROVIDER_ERRORS),
	},
});

function requireChatGptProvider(
	providers: Pick<ProvidersApi, "get">,
	id: string,
): void {
	const provider = providers.get(id);
	if (provider === undefined) throw notFound(`provider ${id} not found`);
	if (provider.type !== "chatgpt") {
		throw new ApiError(
			400,
			"invalid_provider_type",
			`provider ${id} is not a chatgpt provider`,
		);
	}
}

export function chatgptRoutes(deps: AppDeps) {
	const { providers, chatgptAuth } = deps;
	const listeningPort = deps.port;
	const port =
		typeof listeningPort === "number" ? () => listeningPort : listeningPort;
	return createRouter()
		.openapi(statusRoute, (c) => {
			const { id } = c.req.valid("param");
			requireChatGptProvider(providers, id);
			return c.json(chatgptAuth.status(id), 200);
		})
		.openapi(loginRoute, (c) => {
			const { id } = c.req.valid("param");
			requireChatGptProvider(providers, id);
			const login = chatgptAuth.startLogin(
				id,
				`http://127.0.0.1:${port()}${CHATGPT_CALLBACK_PATH}`,
			);
			return c.json(
				{ authorizeUrl: login.authorizationUrl, expiresAt: login.expiresAt },
				200,
			);
		})
		.openapi(logoutRoute, async (c) => {
			const { id } = c.req.valid("param");
			requireChatGptProvider(providers, id);
			await chatgptAuth.logout(id);
			return c.json(chatgptAuth.status(id), 200);
		});
}
