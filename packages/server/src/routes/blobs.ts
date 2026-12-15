import { getBlob } from "@caw/core";
import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "../errors.ts";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";
import { BlobHashParamSchema } from "../schemas.ts";

const blobRoute = createRoute({
	method: "get",
	path: "/blobs/{hash}",
	tags: ["blobs"],
	summary: "Get a stored blob (attached files, tool result bodies)",
	description:
		"Returns the bytes with the media type they were stored with. Blobs are content-addressed by SHA-256, so a response never changes. Responses are sandboxed (`Content-Security-Policy: sandbox`), since tool results may hold HTML fetched from the web.",
	request: { params: BlobHashParamSchema },
	responses: {
		200: {
			description: "The blob's bytes",
			content: {
				"application/octet-stream": {
					schema: z.string().openapi({ format: "binary" }),
				},
			},
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

export function blobRoutes(deps: AppDeps) {
	const { db } = deps;
	return createRouter().openapi(blobRoute, (c) => {
		const { hash } = c.req.valid("param");
		const blob = getBlob(db, hash);
		if (blob === undefined) throw notFound(`blob ${hash} not found`);
		return c.body(new Uint8Array(blob.data), 200, {
			"Content-Type": blob.mediaType,
			"Content-Security-Policy": "sandbox",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, max-age=31536000, immutable",
		});
	});
}
