import {
	GenerationInputSchema,
	GenerationPageSchema,
	GenerationPurposeSchema,
	GenerationRawSchema,
	GenerationSchema,
	GenerationStatusSchema,
	getGeneration,
	getGenerationStepRaw,
	getMessages,
	getResolvedLlmCallContext,
	listGenerations,
	ResolvedModelContextSchema,
} from "@caw/core";
import { createRoute, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { notFound } from "../errors.ts";
import {
	GenerationCallParamSchema,
	GenerationStepParamSchema,
	IdParamSchema,
} from "../params.ts";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";
import {
	generationSummaryView,
	messageViews,
	storedGenerationView,
} from "../views.ts";

const tags = ["generations"];

const listRoute = createRoute({
	method: "get",
	path: "/generations",
	tags,
	summary: "List generations across conversations (newest first)",
	description:
		"Filters are exact matches combined with AND. Generations of conversations in the trash are left out unless `includeDeleted=true` or `conversationId` is given. A cursor is valid only with the filters it was returned for (otherwise 400 `invalid_cursor`); `limit` may change.",
	request: {
		query: z.object({
			cursor: z.string().min(1).optional(),
			limit: z.coerce.number().int().min(1).max(200).optional(),
			conversationId: z.string().min(1).optional(),
			purpose: GenerationPurposeSchema.optional(),
			status: GenerationStatusSchema.optional(),
			provider: z.string().min(1).optional(),
			model: z.string().min(1).optional(),
			includeDeleted: z
				.enum(["true", "false"])
				.optional()
				.transform((v) => v === "true"),
		}),
	},
	responses: {
		200: {
			description: "A page of generations",
			content: { "application/json": { schema: GenerationPageSchema } },
		},
		...errorResponses({ 400: ["invalid_cursor"] }),
	},
});

const getRoute = createRoute({
	method: "get",
	path: "/generations/{id}",
	tags,
	summary: "Get a generation snapshot (settings, input, usage, steps)",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The generation",
			content: { "application/json": { schema: GenerationSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const rawRoute = createRoute({
	method: "get",
	path: "/generations/{id}/steps/{step}/raw",
	tags,
	summary: "Get the request body and raw response chunks of a step",
	description:
		"Each LLM step of a generation has its own raw data; a step whose data is not recorded yet returns a null request body and no chunks. A step that does not exist returns 404, also step 0 of a generation that failed before its first call, as does a prefetch step, which makes no LLM call.",
	request: { params: GenerationStepParamSchema },
	responses: {
		200: {
			description: "The raw data recorded so far",
			content: { "application/json": { schema: GenerationRawSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const contextRoute = createRoute({
	method: "get",
	path: "/generations/{id}/calls/{call}/context",
	tags,
	summary: "Get what an LLM call gave the model",
	description:
		"The context saved when the LLM call started, with each part's reference resolved: `system`, `tools` and `toolChoice` as saved, and each message's parts with their `ref`, `treatment` and the `part` it resolves to (null when the message or the part is not found). Output parts come from the generation's `output` or, while it has none, from the content of the message it writes. A generation or call that does not exist returns 404.",
	request: { params: GenerationCallParamSchema },
	responses: {
		200: {
			description: "The LLM call's context",
			content: {
				"application/json": { schema: ResolvedModelContextSchema },
			},
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const inputRoute = createRoute({
	method: "get",
	path: "/generations/{id}/input",
	tags,
	summary: "Get the system prompt and input messages of a generation",
	description:
		"Messages follow the generation's input message ids. For title generations the appended title request is not a stored message; see the raw request body.",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The generation's input",
			content: { "application/json": { schema: GenerationInputSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const eventsRoute = createRoute({
	method: "get",
	path: "/generations/{id}/events",
	tags,
	summary: "Subscribe to generation progress (Server-Sent Events)",
	description:
		"Each event has `id` = seq, `event` = the event type and `data` = the event as JSON. Events: started, llm-call-start, part-start, delta, part-end, part, usage, retrying, then one of finished / error / aborted, after which the stream ends. `llm-call-start` (`call`: the number of the LLM call, from 0) is sent before each LLM call, with or without tools, and never before the URL prefetch, whose tool calls (with `origin: \"app\"`) and results the application adds as `part` events before the first LLM call. Part indices are positions in the reply's content across LLM calls: text and reasoning parts stream as part-start / delta / part-end, while tool calls and tool results arrive complete in a single `part` event (`index`, `part`). `usage` carries the generation's usage so far, summed over its LLM calls. The terminal event's `content` holds the whole reply, tool parts included. With `Last-Event-ID`, only later events are sent. Once the live events are gone, a single event (seq 0) describing the stored final state is sent.",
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
		...errorResponses({ 404: ["not_found"] }),
	},
});

const abortRoute = createRoute({
	method: "post",
	path: "/generations/{id}/abort",
	tags,
	summary: "Abort a running generation",
	description:
		"Stops the request and keeps the partial output as `aborted`. Returns the generation once it has been finalized; its `status` tells whether it was cut off (it is `complete` or `error` when it ended first). A generation that is no longer running is returned as it is.",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The generation after the abort",
			content: { "application/json": { schema: GenerationSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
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
		.openapi(listRoute, (c) => {
			const page = listGenerations(db, c.req.valid("query"));
			return c.json(
				{
					items: page.items.map(generationSummaryView),
					nextCursor: page.nextCursor ?? null,
				},
				200,
			);
		})
		.openapi(getRoute, (c) => {
			const { id } = c.req.valid("param");
			return c.json(storedGenerationView(db, id), 200);
		})
		.openapi(rawRoute, (c) => {
			const { id, step } = c.req.valid("param");
			requireGeneration(id);
			const raw = getGenerationStepRaw(db, id, step);
			if (raw === undefined) {
				throw notFound(`step ${step} of generation ${id} not found`);
			}
			if (raw.kind !== "llm") {
				throw notFound(
					`step ${step} of generation ${id} has no raw data (${raw.kind} step)`,
				);
			}
			return c.json(
				{
					generationId: id,
					requestBody: raw.requestBody ?? null,
					responseChunks: raw.responseChunks,
				},
				200,
			);
		})
		.openapi(contextRoute, (c) => {
			const { id, call } = c.req.valid("param");
			requireGeneration(id);
			const context = getResolvedLlmCallContext(db, id, call);
			if (context === undefined) {
				throw notFound(`LLM call ${call} of generation ${id} not found`);
			}
			return c.json(context, 200);
		})
		.openapi(inputRoute, (c) => {
			const { id } = c.req.valid("param");
			const generation = requireGeneration(id);
			const ids = generation.inputMessageIds;
			const byId = new Map(
				messageViews(db, getMessages(db, ids)).map((m) => [m.id, m]),
			);
			const messages = ids.flatMap((messageId) => {
				const message = byId.get(messageId);
				return message === undefined ? [] : [message];
			});
			return c.json(
				{
					system: generation.settings.system ?? null,
					messages,
					missingMessageIds: ids.filter((messageId) => !byId.has(messageId)),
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
			if (runner.abort(id)) await runner.wait(id);
			return c.json(storedGenerationView(db, id), 200);
		});
}
