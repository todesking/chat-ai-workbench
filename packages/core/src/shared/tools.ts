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
	})
	.meta({ id: "ToolInfo" });
