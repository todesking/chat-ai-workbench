import { type JsonObject, JsonObjectSchema } from "@caw/shared";
import * as z from "zod";

// The JSON Schema of what the zod schema accepts.
export function jsonSchemaOf(type: z.ZodType): JsonObject {
	const { $schema: _, ...schema } = z.toJSONSchema(type, { io: "input" });
	return JsonObjectSchema.parse(schema);
}
