import {
	type ApiKeySource,
	type Config,
	hasConnectionFields,
	type ProviderConfig,
	providerLabel,
} from "@caw/shared";
import type { AppEventPublisher } from "../app-event-bus.ts";
import { type ChatGptAuth, ChatGptAuthError } from "../chatgpt/oauth.ts";
import { errorMessage } from "../error-message.ts";
import { providerDriver } from "../llm/drivers/index.ts";
import {
	type ListModelsOptions,
	listModels,
	type ModelListResult,
	mergeModels,
} from "../llm/models.ts";
import type { ResolvedProvider } from "../llm/types.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import { ApiKeyError, ApiKeyResolver } from "./api-key.ts";
import { SecretsFile, SecretsFileError } from "./secrets.ts";
import { type ConfigStore, ConfigStoreError } from "./store.ts";

export type ChatGptAuthSource = Pick<
	ChatGptAuth,
	"getAccessToken" | "requestRefresh" | "remove"
>;

export type ProvidersOptions = {
	config: Pick<
		ConfigStore,
		"paths" | "getConfig" | "putProvider" | "deleteProvider"
	>;
	// Supplies the access tokens of chatgpt providers.
	chatgptAuth?: ChatGptAuthSource;
	env?: Record<string, string | undefined>;
	commandTimeoutMs?: number;
	// Told about changed secrets (changes of config.json come from
	// ConfigStore.subscribe).
	events?: AppEventPublisher;
	logger?: Logger;
};

export type ProviderModelList = ModelListResult & {
	// The key the list was requested with, so that callers can keep it out
	// of what they show.
	apiKey?: string;
	// Set instead of `error` when the key could not be resolved, so that
	// nothing was requested; `models` then holds only the manual entries.
	keyError?: ApiKeyError | SecretsFileError;
};

function providerIn(config: Config, name: string): ProviderConfig | undefined {
	return Object.hasOwn(config.providers, name)
		? config.providers[name]
		: undefined;
}

export function resolvedProvider(
	provider: ProviderConfig,
	apiKey: string | undefined,
): ResolvedProvider {
	if (!hasConnectionFields(provider.type)) {
		const baseURL = providerDriver(provider.type).defaultBaseURL;
		return {
			type: provider.type,
			...(baseURL === undefined ? {} : { baseURL }),
			...(apiKey === undefined ? {} : { apiKey }),
		};
	}
	return {
		type: provider.type,
		...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
		...(provider.headers === undefined ? {} : { headers: provider.headers }),
		...(apiKey === undefined ? {} : { apiKey }),
	};
}

// The providers of config.json with their credentials: secrets, API keys
// (from secrets, the environment or commands) and ChatGPT sign-ins. Changes
// to providers go through here so that cached keys and sign-ins are cleaned
// up with them.
export class Providers {
	readonly #config: ProvidersOptions["config"];
	readonly #secrets: SecretsFile;
	readonly #apiKeys: ApiKeyResolver;
	readonly #chatgptAuth: ChatGptAuthSource | undefined;
	readonly #events: AppEventPublisher | undefined;
	readonly #logger: Logger;

	constructor(options: ProvidersOptions) {
		this.#config = options.config;
		this.#events = options.events;
		this.#logger = options.logger ?? consoleLogger;
		this.#secrets = new SecretsFile(
			options.config.paths.secretsPath,
			this.#logger,
		);
		this.#apiKeys = new ApiKeyResolver({
			readSecret: (name) => this.#secrets.get(name),
			env: options.env,
			commandTimeoutMs: options.commandTimeoutMs,
		});
		this.#chatgptAuth = options.chatgptAuth;
		this.#secrets.ensure();
	}

	get(name: string): ProviderConfig | undefined {
		return providerIn(this.#config.getConfig(), name);
	}

	async resolve(name: string): Promise<ResolvedProvider> {
		return this.#resolve(name, this.#require(name));
	}

	// Called after a key was rejected. Drops the cached key of a provider
	// whose key comes from a command, so that the command runs again on the
	// next request (other key sources are not cached), and makes a chatgpt
	// provider refresh its access token before the next use.
	invalidate(name: string): void {
		const provider = this.get(name);
		if (provider?.type === "chatgpt") {
			this.#chatgptAuth?.requestRefresh(name);
			return;
		}
		this.#clearCommandCache(provider?.apiKey);
	}

	// The API key of a tool from `tools.<name>.apiKey` in config.json, or
	// undefined when none is configured. Throws ApiKeyError when the key
	// cannot be resolved.
	async resolveToolApiKey(name: string): Promise<string | undefined> {
		return this.#apiKeys.resolve(this.#toolApiKeySource(name));
	}

	// Called after a tool's key was rejected; drops its cached command key.
	invalidateToolApiKey(name: string): void {
		this.#clearCommandCache(this.#toolApiKeySource(name));
	}

	async put(name: string, provider: ProviderConfig): Promise<void> {
		const previous = this.#config.putProvider(name, provider);
		this.#clearCommandCache(previous?.apiKey);
		this.#clearCommandCache(provider.apiKey);
		if (previous?.type === "chatgpt" && provider.type !== "chatgpt") {
			await this.#removeChatGptSignIn(name);
		}
	}

	async delete(name: string): Promise<boolean> {
		const previous = this.#config.deleteProvider(name);
		if (previous === undefined) return false;
		this.#clearCommandCache(previous.apiKey);
		if (previous.type === "chatgpt") await this.#removeChatGptSignIn(name);
		return true;
	}

	// Lists the models of an existing provider. A rejected key is
	// invalidated.
	async listModels(
		name: string,
		options: ListModelsOptions = {},
	): Promise<ProviderModelList> {
		const provider = this.#require(name);
		const manualModels = provider.models ?? [];
		let resolved: ResolvedProvider;
		try {
			resolved = await this.#resolve(name, provider);
		} catch (error) {
			if (error instanceof ApiKeyError || error instanceof SecretsFileError) {
				return { models: mergeModels([], manualModels), keyError: error };
			}
			throw error;
		}
		const result = await listModels(resolved, manualModels, options);
		if (result.error?.code === "authentication_failed") this.invalidate(name);
		return {
			...result,
			...(resolved.apiKey === undefined ? {} : { apiKey: resolved.apiKey }),
		};
	}

	hasSecret(name: string): boolean {
		return this.#secrets.has(name);
	}

	listSecretNames(): string[] {
		return this.#secrets.names();
	}

	setSecret(name: string, value: string): void {
		this.#secrets.set(name, value);
		this.#events?.publish({ type: "config" });
	}

	deleteSecret(name: string): boolean {
		if (!this.#secrets.delete(name)) return false;
		this.#events?.publish({ type: "config" });
		return true;
	}

	#require(name: string): ProviderConfig {
		const provider = this.get(name);
		if (provider === undefined) {
			throw new ConfigStoreError(
				"provider-not-found",
				`Provider ${name} not found`,
			);
		}
		return provider;
	}

	async #resolve(
		name: string,
		provider: ProviderConfig,
	): Promise<ResolvedProvider> {
		const apiKey =
			provider.type === "chatgpt"
				? await this.#chatgptAccessToken(name, providerLabel(name, provider))
				: await this.#apiKeys.resolve(provider.apiKey);
		return resolvedProvider(provider, apiKey);
	}

	// Revocation failures are logged by ChatGptAuth; they never fail the
	// change to the provider.
	async #removeChatGptSignIn(name: string): Promise<void> {
		if (this.#chatgptAuth === undefined) return;
		try {
			await this.#chatgptAuth.remove(name);
		} catch (error) {
			this.#logger.warn(
				`Failed to remove the ChatGPT sign-in of provider "${name}": ${errorMessage(error)}`,
			);
		}
	}

	// `label` names the provider in the errors shown to the user.
	async #chatgptAccessToken(name: string, label: string): Promise<string> {
		if (this.#chatgptAuth === undefined) {
			throw new ApiKeyError(
				"chatgpt-unavailable",
				"Sign in with ChatGPT is not available in this server",
			);
		}
		try {
			return await this.#chatgptAuth.getAccessToken(name);
		} catch (error) {
			if (!(error instanceof ChatGptAuthError)) throw error;
			switch (error.code) {
				case "signed-out":
					throw new ApiKeyError(
						"chatgpt-signed-out",
						`Provider "${label}" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.`,
					);
				case "needs-sign-in":
					throw new ApiKeyError(
						"chatgpt-needs-sign-in",
						`The ChatGPT sign-in of provider "${label}" is no longer valid. Sign in with ChatGPT again in Settings → Providers.`,
					);
				case "refresh-failed":
					throw new ApiKeyError(
						"chatgpt-refresh-failed",
						`Failed to refresh the ChatGPT access token for provider "${label}": ${error.reason ?? "unexpected response"}`,
					);
			}
		}
	}

	#toolApiKeySource(name: string): ApiKeySource | undefined {
		const tools = this.#config.getConfig().tools ?? {};
		return Object.hasOwn(tools, name) ? tools[name]?.apiKey : undefined;
	}

	#clearCommandCache(source: ApiKeySource | undefined): void {
		if (source !== undefined && "command" in source) {
			this.#apiKeys.clearCommandCache(source.command);
		}
	}
}
