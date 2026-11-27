import type { Provider, ProviderBody, ProviderType } from "./api-types.ts";

export const PROVIDER_TYPES = [
	{ value: "anthropic", label: "Anthropic" },
	{ value: "openai", label: "OpenAI" },
	{ value: "google", label: "Google" },
	{ value: "openai-compatible", label: "OpenAI-compatible" },
	{ value: "chatgpt", label: "ChatGPT (plan usage)" },
] as const satisfies readonly { value: ProviderType; label: string }[];

export function providerTypeLabel(type: ProviderType): string {
	return PROVIDER_TYPES.find((t) => t.value === type)?.label ?? type;
}

// ChatGPT providers have a fixed endpoint and sign in instead of using an API
// key, so they take no base URL, headers or key.
export function hasConnectionFields(type: ProviderType): boolean {
	return type !== "chatgpt";
}

export type ApiKeyMode = "none" | "secret" | "env" | "command";

export const API_KEY_MODES = [
	{ value: "none", label: "No API key" },
	{ value: "secret", label: "Enter directly" },
	{ value: "env", label: "Environment variable" },
	{ value: "command", label: "Command" },
] as const satisfies readonly { value: ApiKeyMode; label: string }[];

export type ProviderForm = {
	name: string;
	type: ProviderType;
	baseURL: string;
	// One `Name: value` per line.
	headers: string;
	// One model id per line.
	models: string;
	apiKeyMode: ApiKeyMode;
	// Empty means the provider name.
	secretName: string;
	// The key typed in; empty keeps the stored one. Never filled from the server.
	secretValue: string;
	envName: string;
	// A JSON array of strings.
	command: string;
};

export type ProviderField = Exclude<keyof ProviderForm, "apiKeyMode" | "type">;

export type ProviderErrors = Partial<Record<ProviderField, string>>;

export function emptyProviderForm(): ProviderForm {
	return {
		name: "",
		type: "openai",
		baseURL: "",
		headers: "",
		models: "",
		apiKeyMode: "secret",
		secretName: "",
		secretValue: "",
		envName: "",
		command: "",
	};
}

export function formFromProvider(provider: Provider): ProviderForm {
	const { apiKey } = provider;
	return {
		...emptyProviderForm(),
		name: provider.name,
		type: provider.type,
		baseURL: provider.baseURL ?? "",
		headers: Object.entries(provider.headers ?? {})
			.map(([name, value]) => `${name}: ${value}`)
			.join("\n"),
		models: (provider.models ?? []).join("\n"),
		apiKeyMode:
			apiKey === undefined
				? hasConnectionFields(provider.type)
					? "none"
					: "secret"
				: "secret" in apiKey
					? "secret"
					: "env" in apiKey
						? "env"
						: "command",
		secretName: apiKey !== undefined && "secret" in apiKey ? apiKey.secret : "",
		envName: apiKey !== undefined && "env" in apiKey ? apiKey.env : "",
		command:
			apiKey !== undefined && "command" in apiKey
				? JSON.stringify(apiKey.command)
				: "",
	};
}

export function secretNameOf(form: ProviderForm): string {
	const name = form.secretName.trim();
	return name === "" ? form.name.trim() : name;
}

// Whether the server already holds the key the form refers to.
export function hasStoredSecret(
	form: ProviderForm,
	existing: Provider | undefined,
): boolean {
	const apiKey = existing?.apiKey;
	return (
		apiKey !== undefined &&
		"secret" in apiKey &&
		apiKey.hasSecret &&
		apiKey.secret === secretNameOf(form)
	);
}

export type ProviderRequests = {
	name: string;
	// PUT /api/secrets/:name, sent before the provider when a key was typed in.
	secret: { name: string; value: string } | undefined;
	// PUT /api/providers/:name
	body: ProviderBody;
};

export type ProviderRequestsResult =
	| { ok: true; requests: ProviderRequests }
	| { ok: false; errors: ProviderErrors };

function lines(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

function parseHeaders(
	text: string,
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
	const headers: Record<string, string> = {};
	for (const line of lines(text)) {
		const colon = line.indexOf(":");
		const name = colon < 0 ? "" : line.slice(0, colon).trim();
		if (name === "") {
			return { ok: false, error: `Expected "Name: value": ${line}` };
		}
		headers[name] = line.slice(colon + 1).trim();
	}
	return { ok: true, value: headers };
}

function parseCommand(
	text: string,
): { ok: true; value: string[] } | { ok: false; error: string } {
	const error =
		'Enter a JSON array of strings, e.g. ["op", "read", "op://..."]';
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { ok: false, error };
	}
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every((item): item is string => typeof item === "string") ||
		value[0] === ""
	) {
		return { ok: false, error };
	}
	return { ok: true, value };
}

function isUrl(text: string): boolean {
	try {
		new URL(text);
		return true;
	} catch {
		return false;
	}
}

// Validates the form and builds the requests that save it. `existing` is
// the provider being edited (undefined when adding one); `takenNames` are
// the names of the other providers.
export function providerRequests(
	form: ProviderForm,
	existing: Provider | undefined,
	takenNames: readonly string[],
): ProviderRequestsResult {
	const errors: ProviderErrors = {};
	const name = existing?.name ?? form.name.trim();
	if (name === "") errors.name = "Required";
	else if (name === "__proto__") errors.name = "Reserved name";
	else if (existing === undefined && takenNames.includes(name)) {
		errors.name = "A provider with this name already exists";
	}

	const body: ProviderBody = { type: form.type };
	const models = [...new Set(lines(form.models))];
	if (!hasConnectionFields(form.type)) {
		if (models.length > 0) body.models = models;
		if (Object.keys(errors).length > 0) return { ok: false, errors };
		return { ok: true, requests: { name, secret: undefined, body } };
	}

	const baseURL = form.baseURL.trim();
	if (baseURL !== "") {
		if (isUrl(baseURL)) body.baseURL = baseURL;
		else errors.baseURL = "Enter a URL";
	} else if (form.type === "openai-compatible") {
		errors.baseURL = "Required for OpenAI-compatible providers";
	}

	const headers = parseHeaders(form.headers);
	if (!headers.ok) errors.headers = headers.error;
	else if (Object.keys(headers.value).length > 0) body.headers = headers.value;

	if (models.length > 0) body.models = models;

	let secret: ProviderRequests["secret"];
	switch (form.apiKeyMode) {
		case "none":
			break;
		case "secret": {
			const secretName = secretNameOf(form);
			if (form.secretName.trim() === "__proto__") {
				errors.secretName = "Reserved name";
			}
			body.apiKey = { secret: secretName };
			if (form.secretValue !== "") {
				secret = { name: secretName, value: form.secretValue };
			} else if (!hasStoredSecret(form, existing)) {
				errors.secretValue = "Enter the API key";
			}
			break;
		}
		case "env": {
			const env = form.envName.trim();
			if (env === "") errors.envName = "Required";
			body.apiKey = { env };
			break;
		}
		case "command": {
			const command = parseCommand(form.command.trim());
			if (command.ok) body.apiKey = { command: command.value };
			else errors.command = command.error;
			break;
		}
	}

	if (Object.keys(errors).length > 0) return { ok: false, errors };
	return { ok: true, requests: { name, secret, body } };
}

// How the provider gets its API key, without the key itself.
export function describeApiKey(provider: Provider): string {
	const { apiKey } = provider;
	if (apiKey === undefined) return "No API key";
	if ("secret" in apiKey) {
		return `Entered directly: ${apiKey.hasSecret ? "Set" : "Not set"}`;
	}
	if ("env" in apiKey) return `Environment variable ${apiKey.env}`;
	return `Command: ${apiKey.command.join(" ")}`;
}
