import { JsonValueSchema } from "@caw/core";
import { z } from "@hono/zod-openapi";

// The API's schemas are named in @caw/core/shared with `.meta({ id })`, but
// that makes the generator recurse forever on z.json(); `.openapi()` names
// it in place. The schema predates the extension of zod, so it lacks the
// method. Evaluated before any route is defined, as the routes import this
// file.
z.ZodType.prototype.openapi.call(JsonValueSchema, "JsonValue");

// Path parameters shared by several routes. `.openapi({ param })` needs
// @hono/zod-openapi's zod, so they stay in the server.

export const IdParamSchema = z.object({
	id: z
		.string()
		.min(1)
		.openapi({ param: { name: "id", in: "path" } }),
});

export const ProjectDocumentParamSchema = IdParamSchema.extend({
	documentId: z
		.string()
		.min(1)
		.openapi({ param: { name: "documentId", in: "path" } }),
});

export const GenerationStepParamSchema = IdParamSchema.extend({
	step: z.coerce
		.number()
		.int()
		.min(0)
		.openapi({
			param: { name: "step", in: "path" },
			description: "The step (LLM call) of the generation, from 0",
		}),
});

export const GenerationCallParamSchema = IdParamSchema.extend({
	call: z.coerce
		.number()
		.int()
		.min(0)
		.openapi({
			param: { name: "call", in: "path" },
			description: "The LLM call of the generation, from 0",
		}),
});

export const NameParamSchema = z.object({
	name: z
		.string()
		.min(1)
		.refine((name) => name !== "__proto__", "Reserved name")
		.openapi({ param: { name: "name", in: "path" } }),
});

export const ProviderIdParamSchema = z.object({
	id: z
		.string()
		.min(1)
		.refine((id) => id !== "__proto__", "Reserved name")
		.openapi({
			param: { name: "id", in: "path" },
			description: "The provider's ID, its key in config.json",
		}),
});

export const BlobHashParamSchema = z.object({
	hash: z
		.string()
		.regex(/^[0-9a-f]{64}$/, "Expected a lowercase SHA-256 hex digest")
		.openapi({ param: { name: "hash", in: "path" } }),
});
