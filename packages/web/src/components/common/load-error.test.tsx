import type { AppEvent } from "@caw/shared";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ConversationSummary,
	GenerationSnapshot,
	GenerationSummary,
	Project,
} from "../../lib/api-types.ts";
import {
	type ApiRoute,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

vi.mock("../../lib/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const conversation: ConversationSummary = {
	id: "c1",
	title: "Trip plans",
	createdAt: 1,
	updatedAt: 1,
	deletedAt: null,
	projectId: null,
	source: null,
	running: false,
	unseenResult: null,
};

const project: Project = {
	id: "pr1",
	name: "Research",
	presetId: null,
	instructions: null,
	createdAt: 1,
	updatedAt: 1,
	lastActivityAt: 1,
	deletedAt: null,
	documentCount: 1,
	conversationCount: 1,
};

const generation: GenerationSummary = {
	id: "g1",
	conversationId: "c1",
	conversationTitle: "Kyoto",
	conversationDeleted: false,
	purpose: "reply",
	presetId: null,
	provider: "p",
	model: "model-1",
	status: "complete",
	usage: null,
	finishReason: "stop",
	error: null,
	attemptCount: 1,
	startedAt: 1000,
	finishedAt: 2500,
	messageId: "a1",
	outputPreview: null,
};

const snapshot: GenerationSnapshot = {
	id: "g1",
	conversationId: "c1",
	purpose: "reply",
	presetId: null,
	provider: "p",
	model: "model-1",
	settings: { provider: "p", model: "model-1" },
	providerSnapshot: { type: "openai" },
	inputMessageIds: [],
	status: "complete",
	usage: null,
	finishReason: "stop",
	error: null,
	startedAt: 1000,
	finishedAt: 2500,
	messageId: "a1",
	previousGenerationId: null,
	previousVersionGenerationId: null,
	output: [],
	toolOptions: null,
	projectContext: null,
	llmCalls: [],
	toolRuns: [],
};

const callSnapshot: GenerationSnapshot = {
	...snapshot,
	llmCalls: [
		{
			call: 0,
			startedAt: 1000,
			finishedAt: 2500,
			attempts: [{ startedAt: 1000, finishedAt: 2500, status: 200 }],
			usage: null,
			finishReason: "stop",
			outputStart: 0,
			outputEnd: 0,
		},
	],
};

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

const projectRoute: ApiRoute = ["GET", /^\/api\/projects\/pr1$/, () => project];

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
		name: "project",
		path: "/p/pr1",
		failing: "/api/projects/pr1",
		reply: project,
		content: () => screen.getByRole("heading", { name: "Research" }),
		error: "Failed to load the project: Broken",
		refetchError: "Could not get the latest version of this project: Broken",
		event: projectEvent,
	},
	{
		name: "project's conversations",
		path: "/p/pr1",
		failing: "/api/conversations",
		query: ["projectId", "pr1"],
		reply: { items: [conversation], nextCursor: null },
		others: [projectRoute],
		content: () => screen.getByRole("link", { name: /^Trip plans/ }),
		error: "Could not load the conversations: Broken",
		event: conversationEvent,
	},
	{
		name: "project's documents",
		path: "/p/pr1?tab=documents",
		failing: "/api/projects/pr1/documents",
		reply: {
			items: [
				{
					id: "d1",
					projectId: "pr1",
					name: "Memo",
					mediaType: "text/markdown",
					fileHash: "f1",
					textHash: "f1",
					chars: 5,
					editable: true,
					createdAt: 1,
					updatedAt: 1,
				},
			],
		},
		others: [projectRoute],
		content: () => screen.getByRole("link", { name: "Memo" }),
		error: "Could not load the documents: Broken",
		event: projectEvent,
	},
	{
		name: "sidebar's projects",
		path: "/settings/general",
		failing: "/api/projects",
		reply: { items: [project] },
		content: () => screen.getByRole("link", { name: "Research" }),
		error: "Failed to load projects: Broken",
		event: projectEvent,
	},
	{
		name: "trash's conversations",
		path: "/trash",
		failing: "/api/conversations",
		query: ["state", "deleted"],
		reply: { items: [{ ...conversation, deletedAt: 5 }], nextCursor: null },
		content: () => screen.getByRole("listitem", { name: "Trip plans" }),
		error: "Could not load the trash: Broken",
		event: conversationEvent,
	},
	{
		name: "trash's projects",
		path: "/trash",
		failing: "/api/projects",
		query: ["state", "deleted"],
		reply: { items: [{ ...project, deletedAt: 5 }] },
		content: () => screen.getByRole("listitem", { name: "Research" }),
		error: "Could not load the deleted projects: Broken",
		event: projectEvent,
	},
	{
		name: "generation list",
		path: "/generations",
		failing: "/api/generations",
		reply: { items: [generation], nextCursor: null },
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
		error: "Failed to load the generation: Broken",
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
		error: "Failed to load the input: Broken",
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
		error: "Failed to load the raw data: Broken",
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
			generationRoute({
				...snapshot,
				presetId: "a",
				settings: { ...snapshot.settings, presetId: "a" },
			}),
		],
		open: () => openTab("Diff"),
		content: () => screen.getByRole("table", { name: "Settings differences" }),
		error: "Failed to load the presets: Broken",
		event: configEvent,
	},
	{
		name: "previous reply of a generation's settings diff",
		path: "/generations/g2",
		failing: "/api/generations/g1",
		reply: snapshot,
		others: [
			generationRoute({
				...snapshot,
				id: "g2",
				settings: { provider: "p", model: "model-2" },
				previousGenerationId: "g1",
			}),
		],
		open: () => openTab("Diff"),
		content: () => screen.getByRole("table", { name: "Settings differences" }),
		error: "Failed to load the previous reply: Broken",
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
		error: "Could not load the presets: Broken",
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
		expect(await screen.findByText(c.error)).toBeInTheDocument();
		expect(c.content).toThrow();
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
