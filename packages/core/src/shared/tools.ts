import * as z from "zod";

export const ToolInfoSchema = z
	.object({
		name: z.string(),
		description: z.string().meta({
			description: "The description shown to the model",
		}),
	})
	.meta({ id: "ToolInfo" });
