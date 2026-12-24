import { toEventIterator } from "@caw/core";
import type { AppEvent } from "@caw/shared";
import { createRoute, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";

const eventsRoute = createRoute({
	method: "get",
	path: "/events",
	tags: ["events"],
	summary: "Subscribe to changes of the whole application (Server-Sent Events)",
	description:
		"Each event has `event` = the event type and `data` = the event as JSON. Events tell what changed, not the new value: fetch it again. They are sent after the change has been stored, whichever client made it. `conversation` (`id`, `detail`): a conversation was created, updated, seen, deleted, restored or purged (deleted for good: fetching it gives 404), got a message, or one of its replies started or ended; `detail` is false when only what the conversation list shows changed (seen). `generation` (`id`, `conversationId`): a generation started or ended; its progress is at `GET /api/generations/{id}/events`. `project` (`projectId`): a project was created, changed or deleted, or one of its documents was added, changed or deleted (deleting a project also sends `conversation` for each conversation it moved to the trash; moving a conversation into or out of a project sends `conversation`). `config`: `config.json` (also edited by hand, or no longer valid) or the secrets changed. `chatgpt` (`provider`): a provider was signed in to or out of ChatGPT, or its sign-in is no longer valid. Events have no id and are never sent again (`Last-Event-ID` is ignored), so whenever the stream is opened, also on reconnecting, fetch everything shown again: changes made while disconnected are not reported. The stream stays open until the client disconnects or the server shuts down.",
	responses: {
		200: {
			description: "An event stream",
			content: { "text/event-stream": { schema: z.string() } },
		},
		...errorResponses(),
	},
});

export function eventRoutes(deps: AppDeps) {
	const { events } = deps;
	return createRouter().openapi(eventsRoute, (c) => {
		// The body of a HEAD response is dropped without being cancelled, which
		// would leave the subscription behind.
		if (c.req.method === "HEAD") {
			return c.body(null, 200, { "content-type": "text/event-stream" });
		}
		const controller = new AbortController();
		const changes = toEventIterator<AppEvent>(
			(observer) => events.subscribe(observer),
			controller.signal,
		);
		return streamSSE(c, async (stream) => {
			stream.onAbort(() => controller.abort());
			// A comment, so that proxies which wait for the body pass on the
			// response at once.
			await stream.write(": connected\n\n");
			for await (const event of changes) {
				await stream.writeSSE({
					event: event.type,
					data: JSON.stringify(event),
				});
			}
		});
	});
}
