import type { Config, ProviderConfig } from "@caw/shared";

// An ID such as "constructor" must not reach Object.prototype.
export function providerIn(
	config: Pick<Config, "providers">,
	id: string,
): ProviderConfig | undefined {
	return Object.hasOwn(config.providers, id) ? config.providers[id] : undefined;
}
