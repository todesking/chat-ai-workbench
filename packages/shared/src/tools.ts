import * as z from "zod";
import { JsonObjectSchema } from "./json-value.ts";

export const ToolInfoSchema = z
	.object({
		name: z.string(),
		description: z.string().meta({
			description: "The description shown to the model",
		}),
		optionsSchema: JsonObjectSchema.meta({
			description:
				"The JSON Schema of the tool's options, the value of `tools.<name>` in the generation settings",
		}),
		defaults: JsonObjectSchema.meta({
			description:
				"The tool's default options in config.json (`tools.<name>.options`, empty when unset), which `tools.<name>` in the generation settings overrides as a JSON Merge Patch; the schema's defaults apply to what neither sets",
		}),
	})
	.meta({ id: "ToolInfo" });

export const ToolOptionsBodySchema = JsonObjectSchema.meta({
	description:
		"The tool's default options, checked against its options schema and saved as sent; an empty object removes them",
});
