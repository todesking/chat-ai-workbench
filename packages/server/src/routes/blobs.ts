import { getBlob, uploadAttachment } from "@caw/core";
import {
	ATTACHMENT_MAX_BYTES,
	UploadBlobBodySchema,
	UploadedBlobSchema,
} from "@caw/shared";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import {
	ApiError,
	errorResponse,
	notFound,
	validationError,
} from "../errors.ts";
import { BlobHashParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
} from "../router.ts";

const PDF_MEDIA_TYPE = "application/pdf";

// Room for the multipart framing around the largest file accepted.
export const BLOB_UPLOAD_MAX_BYTES = ATTACHMENT_MAX_BYTES + 1024 * 1024;

const uploadRoute = createRoute({
	method: "post",
	path: "/blobs",
	tags: ["blobs"],
	summary: "Upload a file to attach to a message",
	description:
		"Stores the file as a blob for a `file` part of a message posted later. A blob that no message refers to is kept for 24 hours after its last upload, then deleted. Fails with 400 bad_request without a `file` field holding a file, 415 unsupported_media_type for other formats, 413 file_too_large beyond 20 MB (the whole request is refused before it is read when it is larger), and 400 invalid_file for text that is not UTF-8.",
	middleware: [
		bodyLimit({
			maxSize: BLOB_UPLOAD_MAX_BYTES,
			onError: () => {
				throw new ApiError(
					413,
					"file_too_large",
					`The request exceeds ${BLOB_UPLOAD_MAX_BYTES} bytes`,
				);
			},
		}),
	],
	request: {
		body: {
			content: { "multipart/form-data": { schema: UploadBlobBodySchema } },
			required: true,
		},
	},
	responses: {
		201: {
			description: "The stored blob",
			content: { "application/json": { schema: UploadedBlobSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			400: ["invalid_file"],
			413: ["file_too_large"],
		}),
	},
});

const blobRoute = createRoute({
	method: "get",
	path: "/blobs/{hash}",
	tags: ["blobs"],
	summary: "Get a stored blob (attached files, tool result bodies)",
	description:
		"Returns the bytes with the media type they were stored with. Blobs are content-addressed by SHA-256, so a response never changes. Responses are sandboxed (`Content-Security-Policy: sandbox`), since tool results may hold HTML fetched from the web, except PDFs, which browsers do not display in a sandbox. A PDF is sent as `application/pdf` without parameters.",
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
	return createRouter()
		.openapi(
			uploadRoute,
			async (c) => {
				const { file } = c.req.valid("form");
				const filename = file.name.trim();
				const uploaded = uploadAttachment(db, {
					filename: filename === "" ? null : filename,
					contentType: file.type,
					bytes: new Uint8Array(await file.arrayBuffer()),
				});
				return c.json(uploaded, 201);
			},
			(result, c) => {
				if (result.success) return;
				if (result.target === "form") {
					throw new ApiError(
						400,
						"bad_request",
						"The request needs one `file` field holding a file",
					);
				}
				return errorResponse(c, validationError(result.error, result.target));
			},
		)
		.openapi(blobRoute, (c) => {
			const { hash } = c.req.valid("param");
			const blob = getBlob(db, hash);
			if (blob === undefined) throw notFound(`blob ${hash} not found`);
			// The stored type of a fetched page is the remote server's header, where
			// a browser would let a later comma separated type win. So an unsandboxed
			// response never repeats it.
			const isPdf =
				blob.mediaType.split(";")[0]?.trim().toLowerCase() === PDF_MEDIA_TYPE;
			return c.body(new Uint8Array(blob.data), 200, {
				"Content-Type": isPdf ? PDF_MEDIA_TYPE : blob.mediaType,
				...(isPdf ? {} : { "Content-Security-Policy": "sandbox" }),
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, max-age=31536000, immutable",
			});
		});
}
