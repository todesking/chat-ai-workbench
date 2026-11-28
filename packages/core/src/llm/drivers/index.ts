import type { ProviderType } from "../../shared/providers.ts";
import { anthropicDriver } from "./anthropic.ts";
import { chatgptDriver } from "./chatgpt.ts";
import type { ProviderDriver } from "./driver.ts";
import { googleDriver } from "./google.ts";
import { openaiDriver } from "./openai.ts";
import { openaiCompatibleDriver } from "./openai-compatible.ts";

export type { ProviderCall, ProviderDriver } from "./driver.ts";
export { OPENAI_COMPATIBLE_PROVIDER_NAME } from "./openai-compatible.ts";

const DRIVERS: Record<ProviderType, ProviderDriver> = {
	anthropic: anthropicDriver,
	openai: openaiDriver,
	google: googleDriver,
	"openai-compatible": openaiCompatibleDriver,
	chatgpt: chatgptDriver,
};

export function providerDriver(type: ProviderType): ProviderDriver {
	return DRIVERS[type];
}
