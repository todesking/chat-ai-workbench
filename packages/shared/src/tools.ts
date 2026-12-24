import * as z from "zod";
import { JsonObjectSchema } from "./json-value.ts";
import { ProviderTypeSchema } from "./providers.ts";

export const ToolInfoSchema = z
	.object({
		name: z.string(),
		description: z.string().meta({
			description:
				"The description shown to the model (that of a tool the provider runs is not sent)",
		}),
		optionsSchema: JsonObjectSchema.meta({
			description:
				"The JSON Schema of the tool's options, the value of `tools.<name>` in the generation settings",
		}),
		defaults: JsonObjectSchema.meta({
			description:
				"The tool's default options in config.json (`tools.<name>.options`, empty when unset), which `tools.<name>` in the generation settings overrides as a JSON Merge Patch; the schema's defaults apply to what neither sets",
		}),
		providerTypes: ProviderTypeSchema.array().optional().meta({
			description:
				"Set for a tool the provider runs: the provider types that have it. A generation that enables it with another type fails with `invalid_settings`",
		}),
	})
	.meta({ id: "ToolInfo" });

export const ToolOptionsBodySchema = JsonObjectSchema.meta({
	description:
		"The tool's default options, checked against its options schema and saved as sent; an empty object removes them",
});
