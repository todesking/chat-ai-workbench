import { getGeneration, getGenerationRaw } from "@caw/core";
import { createRoute, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { notFound } from "../errors.ts";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";
import {
	AbortResultSchema,
	GenerationRawSchema,
	GenerationSchema,
	IdParamSchema,
} from "../schemas.ts";
import { generationView } from "../views.ts";

const tags = ["generations"];

const getRoute = createRoute({
	method: "get",
	path: "/generations/{id}",
	tags,
	summary: "Get a generation snapshot (settings, input, attempts, usage)",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The generation",
			content: { "application/json": { schema: GenerationSchema } },
		},
		...errorResponses,
	},
});

const rawRoute = createRoute({
	method: "get",
	path: "/generations/{id}/raw",
	tags,
	summary: "Get the request body and raw response chunks",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The raw data recorded so far",
			content: { "application/json": { schema: GenerationRawSchema } },
		},
		...errorResponses,
	},
});

const eventsRoute = createRoute({
	method: "get",
	path: "/generations/{id}/events",
	tags,
	summary: "Subscribe to generation progress (Server-Sent Events)",
	description:
		"Each event has `id` = seq, `event` = the event type and `data` = the event as JSON. Events: started, part-start, delta, part-end, usage, retrying, then one of finished / error / aborted, after which the stream ends. With `Last-Event-ID`, only later events are sent. Once the live events are gone, a single event (seq 0) describing the stored final state is sent.",
	request: {
		params: IdParamSchema,
		headers: z.object({
			"last-event-id": z.string().regex(/^\d+$/).optional().openapi({
				description:
					"Resume after this event id (sent automatically by EventSource)",
			}),
		}),
	},
	responses: {
		200: {
			description: "An event stream",
			content: { "text/event-stream": { schema: z.string() } },
		},
		...errorResponses,
	},
});

const abortRoute = createRoute({
	method: "post",
	path: "/generations/{id}/abort",
	tags,
	summary: "Abort a running generation",
	description:
		"Stops the request and keeps the partial output as `aborted`. Returns once the generation has been finalized. Aborting a generation that is no longer running is not an error (`aborted: false`).",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The generation after the abort",
			content: { "application/json": { schema: AbortResultSchema } },
		},
		...errorResponses,
	},
});

export function generationRoutes(deps: AppDeps) {
	const { db, runner } = deps;
	const requireGeneration = (id: string) => {
		const generation = getGeneration(db, id);
		if (generation === undefined) throw notFound(`generation ${id} not found`);
		return generation;
	};
	return createRouter()
		.openapi(getRoute, (c) => {
			const { id } = c.req.valid("param");
			return c.json(generationView(db, requireGeneration(id)), 200);
		})
		.openapi(rawRoute, (c) => {
			const { id } = c.req.valid("param");
			requireGeneration(id);
			const raw = getGenerationRaw(db, id);
			return c.json(
				{
					generationId: id,
					requestBody: raw?.requestBody ?? null,
					responseChunks: raw?.responseChunks ?? [],
				},
				200,
			);
		})
		.openapi(eventsRoute, (c) => {
			const { id } = c.req.valid("param");
			const lastEventId = c.req.valid("header")["last-event-id"];
			requireGeneration(id);
			const controller = new AbortController();
			const events = runner.events(id, {
				after: lastEventId === undefined ? 0 : Number(lastEventId),
				signal: controller.signal,
			});
			return streamSSE(c, async (stream) => {
				stream.onAbort(() => controller.abort());
				for await (const event of events) {
					await stream.writeSSE({
						id: String(event.seq),
						event: event.type,
						data: JSON.stringify(event),
					});
				}
			});
		})
		.openapi(abortRoute, async (c) => {
			const { id } = c.req.valid("param");
			requireGeneration(id);
			const aborted = runner.abort(id);
			if (aborted) await runner.wait(id);
			return c.json(
				{ aborted, generation: generationView(db, requireGeneration(id)) },
				200,
			);
		});
}
