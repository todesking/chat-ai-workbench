import type { AppEvent } from "@caw/shared";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerationSnapshot } from "../../api/types.ts";
import {
	conversation,
	generation,
	llmCall,
	message,
	project,
	projectDocument,
} from "../../test-fixtures.ts";
import {
	type ApiRoute,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const tripPlans = conversation.summary("c1", { title: "Trip plans" });

const research = project("pr1", { name: "Research" });

const snapshot = generation.snapshot("g1");

const callSnapshot = generation.snapshot("g1", { llmCalls: [llmCall()] });

const generationRoute = (reply: GenerationSnapshot): ApiRoute => [
	"GET",
	new RegExp(`^/api/generations/${reply.id}$`),
	() => reply,
];

async function openTab(name: string) {
	await userEvent.click(await screen.findByRole("tab", { name }));
}

const appSettings = {
	defaultPresetId: null,
	titleGeneration: null,
	ui: { submitKey: "mod+enter" },
};

const projectRoute: ApiRoute = [
	"GET",
	/^\/api\/projects\/pr1$/,
	() => research,
];

const conversationEvent: AppEvent = {
	type: "conversation",
	id: "c1",
	detail: true,
};
const projectEvent: AppEvent = { type: "project", projectId: "pr1" };
const configEvent: AppEvent = { type: "config" };
const generationEvent: AppEvent = {
	type: "generation",
	id: "g1",
	conversationId: "c1",
};

type Case = {
	name: string;
	path: string;
	// The request that fails, by path and `state` or `projectId` in its query.
	failing: string;
	query?: [key: string, value: string];
	reply: unknown;
	others?: ApiRoute[];
	// Opens what shows the reply, when the page does not at first.
	open?: () => Promise<void>;
	// What the page shows of the reply.
	content: () => HTMLElement;
	// The error of a first load, and of a later one when it is another text.
	error: string;
	refetchError?: string;
	event: AppEvent;
};

const cases: Case[] = [
	{
		name: "conversation",
		path: "/c/c1",
		failing: "/api/conversations/c1",
		reply: conversation.detail("c1", {
			messages: [message.user("m1", { text: "Where to?" })],
		}),
		content: () => screen.getByText("Where to?"),
		error: "Could not load the conversation: Broken",
		refetchError:
			"Could not get the latest version of this conversation: Broken",
		event: conversationEvent,
	},
	{
		name: "project",
		path: "/p/pr1",
		failing: "/api/projects/pr1",
		reply: research,
		content: () => screen.getByRole("heading", { name: "Research" }),
		error: "Could not load the project: Broken",
		refetchError: "Could not get the latest version of this project: Broken",
		event: projectEvent,
	},
	{
		name: "project's conversations",
		path: "/p/pr1",
		failing: "/api/conversations",
		query: ["projectId", "pr1"],
		reply: { items: [tripPlans], nextCursor: null },
		others: [projectRoute],
		content: () => screen.getByRole("link", { name: /^Trip plans/ }),
		error: "Could not load the conversations: Broken",
		event: conversationEvent,
	},
	{
		name: "project's documents",
		path: "/p/pr1?tab=documents",
		failing: "/api/projects/pr1/documents",
		reply: { items: [projectDocument.summary("d1", { name: "Memo" })] },
		others: [projectRoute],
		content: () => screen.getByRole("link", { name: "Memo" }),
		error: "Could not load the documents: Broken",
		event: projectEvent,
	},
	{
		name: "project's document",
		path: "/p/pr1/documents/d1",
		failing: "/api/projects/pr1/documents/d1",
		reply: projectDocument.detail("d1", { name: "Memo" }),
		others: [projectRoute],
		content: () => screen.getByRole("heading", { name: "Memo" }),
		error: "Could not load the document: Broken",
		refetchError: "Could not get the latest version of this document: Broken",
		event: projectEvent,
	},
	{
		name: "sidebar's projects",
		path: "/settings/general",
		failing: "/api/projects",
		reply: { items: [research] },
		content: () => screen.getByRole("link", { name: "Research" }),
		error: "Could not load projects: Broken",
		event: projectEvent,
	},
	{
		name: "trash's conversations",
		path: "/trash",
		failing: "/api/conversations",
		query: ["state", "deleted"],
		reply: { items: [{ ...tripPlans, deletedAt: 5 }], nextCursor: null },
		content: () => screen.getByRole("listitem", { name: "Trip plans" }),
		error: "Could not load the trash: Broken",
		event: conversationEvent,
	},
	{
		name: "trash's projects",
		path: "/trash",
		failing: "/api/projects",
		query: ["state", "deleted"],
		reply: { items: [{ ...research, deletedAt: 5 }] },
		content: () => screen.getByRole("listitem", { name: "Research" }),
		error: "Could not load the deleted projects: Broken",
		event: projectEvent,
	},
	{
		name: "generation list",
		path: "/generations",
		failing: "/api/generations",
		reply: { items: [generation.summary("g1")], nextCursor: null },
		content: () => screen.getByRole("table", { name: "Generations" }),
		error: "Could not load the generations: Broken",
		event: generationEvent,
	},
	{
		name: "generation details",
		path: "/generations/g1",
		failing: "/api/generations/g1",
		reply: snapshot,
		content: () => screen.getByRole("tab", { name: "Overview" }),
		error: "Could not load the generation: Broken",
		refetchError: "Could not get the latest version of this generation: Broken",
		event: generationEvent,
	},
	{
		name: "input of a generation's step",
		path: "/generations/g1",
		failing: "/api/generations/g1/calls/0/context",
		reply: {
			system: [{ source: "settings", text: "Be brief" }],
			tools: [],
			messages: [],
		},
		others: [generationRoute(callSnapshot)],
		open: () => openTab("Steps"),
		content: () => screen.getByRole("list", { name: "Input" }),
		error: "Could not load the input: Broken",
		event: generationEvent,
	},
	{
		name: "raw data of a generation's step",
		path: "/generations/g1",
		failing: "/api/generations/g1/calls/0/raw",
		reply: { generationId: "g1", call: 0, requestBody: "{}", attempts: [] },
		others: [generationRoute(callSnapshot)],
		open: async () => {
			await openTab("Steps");
			await openTab("Raw data");
		},
		content: () => screen.getByRole("region", { name: "Request body" }),
		error: "Could not load the raw data: Broken",
		event: generationEvent,
	},
	{
		name: "presets of a generation's settings diff",
		path: "/generations/g1",
		failing: "/api/presets",
		reply: [
			{ id: "a", name: "Fast", settings: { provider: "p", model: "small" } },
		],
		others: [
			generationRoute(
				generation.snapshot("g1", {
					settings: { provider: "p", model: "model-1", presetId: "a" },
				}),
			),
		],
		open: () => openTab("Diff"),
		content: () => screen.getByRole("table", { name: "Settings differences" }),
		error: "Could not load the presets: Broken",
		event: configEvent,
	},
	{
		name: "previous reply of a generation's settings diff",
		path: "/generations/g2",
		failing: "/api/generations/g1",
		reply: snapshot,
		others: [
			generationRoute(
				generation.snapshot("g2", {
					settings: { provider: "p", model: "model-2" },
					previousGenerationId: "g1",
				}),
			),
		],
		open: () => openTab("Diff"),
		content: () => screen.getByRole("table", { name: "Settings differences" }),
		error: "Could not load the previous reply: Broken",
		event: generationEvent,
	},
	{
		name: "providers",
		path: "/settings/providers",
		failing: "/api/providers",
		reply: [{ id: "local", name: null, type: "openai" }],
		content: () => screen.getByRole("list", { name: "Providers" }),
		error: "Could not load the providers: Broken",
		event: configEvent,
	},
	{
		name: "presets",
		path: "/settings/presets",
		failing: "/api/presets",
		reply: [
			{ id: "a", name: "Fast", settings: { provider: "p", model: "small" } },
		],
		content: () => screen.getByRole("list", { name: "Presets" }),
		error: "Could not load the presets: Broken",
		event: configEvent,
	},
	{
		name: "application settings of the presets page",
		path: "/settings/presets",
		failing: "/api/config/app",
		reply: appSettings,
		others: [["GET", /^\/api\/presets$/, () => []]],
		content: () => screen.getByText("No presets yet."),
		error: "Could not load the settings: Broken",
		event: configEvent,
	},
	{
		name: "tools",
		path: "/settings/tools",
		failing: "/api/tools",
		reply: [
			{
				name: "web_fetch",
				description: "Fetch a web page",
				optionsSchema: { type: "object", properties: {} },
				defaults: {},
			},
		],
		content: () => screen.getByRole("region", { name: "web_fetch" }),
		error: "Could not load the tools: Broken",
		event: configEvent,
	},
	{
		name: "general settings",
		path: "/settings/general",
		failing: "/api/config/app",
		reply: appSettings,
		content: () => screen.getByRole("combobox", { name: "Send messages with" }),
		error: "Could not load the settings: Broken",
		event: configEvent,
	},
];

// Answers the case's request with an error while `state.failing`.
function mockCase(c: Case, state: { failing: boolean }) {
	const broken = new Reply(400, {
		error: { code: "bad_request", message: "Broken" },
	});
	const empty = c.failing === "/api/projects" ? { items: [] } : undefined;
	mockApi([
		["GET", /^\/api\/providers$/, () => []],
		["GET", /^\/api\/presets$/, () => []],
		...(c.others ?? []),
		[
			"GET",
			new RegExp(`^${c.failing}$`),
			({ url }) => {
				const [key, value] = c.query ?? [];
				if (key !== undefined && url.searchParams.get(key) !== value) {
					return empty ?? { items: [], nextCursor: null };
				}
				return state.failing ? broken : c.reply;
			},
		],
	]);
}

describe("failed loads", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(cases)("shows only the error of a first load: $name", async (c) => {
		mockCase(c, { failing: true });
		await renderApp(c.path);
		await c.open?.();
		expect(await screen.findByText(c.error)).toHaveClass("text-destructive");
		expect(c.content).toThrow();
	});

	it.each([
		{ path: "/c/gone", text: "This conversation does not exist." },
		{ path: "/p/gone", text: "This project does not exist." },
		{ path: "/p/pr1/documents/gone", text: "This document does not exist." },
		{ path: "/generations/gone", text: "This generation does not exist." },
	])("tells of what is missing without an error: $path", async (c) => {
		mockApi([
			projectRoute,
			[
				"GET",
				/\/gone$/,
				() =>
					new Reply(404, { error: { code: "not_found", message: "Missing" } }),
			],
		]);
		await renderApp(c.path);
		const text = await screen.findByText(c.text);
		expect(text).toHaveClass("text-muted-foreground");
		expect(text).not.toHaveClass("text-destructive");
		expect(screen.queryByText(/Missing/)).toBeNull();
	});

	it.each(cases)("keeps what was loaded: $name", async (c) => {
		const state = { failing: false };
		mockCase(c, state);
		await renderApp(c.path);
		await c.open?.();
		const content = await waitFor(c.content);

		state.failing = true;
		appEvents().onEvent(c.event);
		const error = c.refetchError ?? c.error;
		expect(await screen.findByText(error)).toBeInTheDocument();
		// The same element: it was not mounted again.
		expect(content).toBeInTheDocument();

		state.failing = false;
		appEvents().onEvent(c.event);
		await waitFor(() => expect(screen.queryByText(error)).toBeNull());
		expect(content).toBeInTheDocument();
	});
});
