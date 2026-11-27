import { createRoute } from "@hono/zod-openapi";
import { ApiError, notFound } from "../errors.ts";
import {
	type AppDeps,
	type ConfigSource,
	createRouter,
	errorResponses,
} from "../router.ts";
import {
	ChatGptLoginSchema,
	ChatGptStatusSchema,
	NameParamSchema,
} from "../schemas.ts";

export const CHATGPT_CALLBACK_PATH = "/auth/callback";

const notChatGptDescription =
	"404 if the provider does not exist, 400 (`invalid_provider_type`) if it is not of type `chatgpt`.";

const statusRoute = createRoute({
	method: "get",
	path: "/providers/{name}/chatgpt",
	tags: ["providers"],
	summary: "Get the ChatGPT sign-in state of a chatgpt provider",
	description: `Token values are never returned. ${notChatGptDescription}`,
	request: { params: NameParamSchema },
	responses: {
		200: {
			description: "The sign-in state",
			content: { "application/json": { schema: ChatGptStatusSchema } },
		},
		...errorResponses,
	},
});

const loginRoute = createRoute({
	method: "post",
	path: "/providers/{name}/chatgpt/login",
	tags: ["providers"],
	summary: "Start signing in to ChatGPT",
	description: `Returns the authorization URL to open in the browser. After the user approves, ChatGPT redirects to \`http://127.0.0.1:<port>${CHATGPT_CALLBACK_PATH}\`, which completes the sign-in; poll the sign-in state to see the result. ${notChatGptDescription}`,
	request: { params: NameParamSchema },
	responses: {
		200: {
			description: "The sign-in request",
			content: { "application/json": { schema: ChatGptLoginSchema } },
		},
		...errorResponses,
	},
});

const logoutRoute = createRoute({
	method: "post",
	path: "/providers/{name}/chatgpt/logout",
	tags: ["providers"],
	summary: "Sign out of ChatGPT",
	description: `Revokes the refresh token and removes the tokens. If the revocation fails, the tokens are removed anyway. ${notChatGptDescription}`,
	request: { params: NameParamSchema },
	responses: {
		200: {
			description: "The new sign-in state",
			content: { "application/json": { schema: ChatGptStatusSchema } },
		},
		...errorResponses,
	},
});

function requireChatGptProvider(config: ConfigSource, name: string): void {
	const { providers } = config.getConfig();
	const provider = Object.hasOwn(providers, name) ? providers[name] : undefined;
	if (provider === undefined) throw notFound(`provider ${name} not found`);
	if (provider.type !== "chatgpt") {
		throw new ApiError(
			400,
			"invalid_provider_type",
			`provider ${name} is not a chatgpt provider`,
		);
	}
}

export function chatgptRoutes(deps: AppDeps) {
	const { config, chatgptAuth } = deps;
	const listeningPort = deps.port;
	const port =
		typeof listeningPort === "number" ? () => listeningPort : listeningPort;
	return createRouter()
		.openapi(statusRoute, (c) => {
			const { name } = c.req.valid("param");
			requireChatGptProvider(config, name);
			return c.json(chatgptAuth.status(name), 200);
		})
		.openapi(loginRoute, (c) => {
			const { name } = c.req.valid("param");
			requireChatGptProvider(config, name);
			const login = chatgptAuth.startLogin(
				name,
				`http://127.0.0.1:${port()}${CHATGPT_CALLBACK_PATH}`,
			);
			return c.json(
				{ authorizeUrl: login.authorizationUrl, expiresAt: login.expiresAt },
				200,
			);
		})
		.openapi(logoutRoute, async (c) => {
			const { name } = c.req.valid("param");
			requireChatGptProvider(config, name);
			await chatgptAuth.logout(name);
			return c.json(chatgptAuth.status(name), 200);
		});
}
