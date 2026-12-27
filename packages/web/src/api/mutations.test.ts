import type { PresetSettings } from "@caw/shared";
import {
	MutationObserver,
	type MutationObserverOptions,
	type QueryClient,
	QueryObserver,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiRoute, deferred, mockApi, Reply } from "../test-utils.tsx";
import type { ApiError } from "./client.ts";
import * as mutations from "./mutations.ts";
import { queryKeys } from "./queries.ts";
import { createQueryClient } from "./query-client.ts";

const KEYS = {
	list: queryKeys.conversationList,
	c1: queryKeys.conversation("c1"),
	c2: queryKeys.conversation("c2"),
	g1: queryKeys.generation("g1"),
	projects: queryKeys.projectList,
	p1: queryKeys.project("p1"),
	"p1 documents": queryKeys.projectDocuments("p1"),
	p2: queryKeys.project("p2"),
	presets: queryKeys.presets,
	providers: queryKeys.providers,
};
type Name = keyof typeof KEYS;

const SETTINGS = {
	defaultPresetId: "preset",
	titleGeneration: null,
	ui: { submitKey: "enter" },
};
const PRESET_SETTINGS: PresetSettings = { provider: "x", model: "m" };
const TOOL = { name: "t", description: "", optionsSchema: {}, defaults: {} };

// Answers for the operations below.
const ROUTES: ApiRoute[] = [
	["GET", /./, () => SETTINGS],
	["POST", /./, () => ({ id: "x" })],
	["PATCH", /./, () => ({ id: "x" })],
	["PUT", /./, () => ({ ...TOOL })],
	["DELETE", /./, () => undefined],
	["POST", /\/purge$/, () => undefined],
	["POST", /^\/api\/projects$/, () => ({ id: "p1" })],
	["POST", /\/title-generations$/, () => ({ id: "g1" })],
	["PATCH", /^\/api\/config\/app$/, () => SETTINGS],
];

const LISTS: Name[] = ["list", "projects"];
// A change to a conversation also changes what the projects count.
const SEEN: Name[] = [...LISTS, "p1", "p2"];
const CONVERSATION: Name[] = [...SEEN, "c1"];
const PROJECT: Name[] = ["projects", "p1", "p1 documents"];
const WITH_CONVERSATIONS: Name[] = [...PROJECT, "p2", "list", "c1", "c2"];
const CONFIG: Name[] = ["presets", "providers"];

const document = { projectId: "p1", documentId: "d1" };

let queryClient: QueryClient;

function run<TData, TVariables>(
	options: MutationObserverOptions<TData, ApiError, TVariables>,
	variables: TVariables,
) {
	return new MutationObserver(queryClient, options).mutate(variables);
}

const OPERATIONS: Record<string, [run: () => Promise<unknown>, Name[]]> = {
	deleteConversation: [
		() => run(mutations.deleteConversation, { id: "c1" }),
		CONVERSATION,
	],
	restoreConversation: [
		() => run(mutations.restoreConversation, { id: "c1" }),
		CONVERSATION,
	],
	purgeConversation: [
		() => run(mutations.purgeConversation, { id: "c1" }),
		CONVERSATION,
	],
	moveConversation: [
		() => run(mutations.moveConversation, { id: "c1", projectId: "p1" }),
		CONVERSATION,
	],
	renameConversation: [
		() => run(mutations.renameConversation, { id: "c1", title: "T" }),
		CONVERSATION,
	],
	markConversationSeen: [() => run(mutations.markConversationSeen, "c1"), SEEN],
	regenerateTitle: [() => run(mutations.regenerateTitle, { id: "c1" }), ["g1"]],
	createProject: [() => run(mutations.createProject, "P"), PROJECT],
	updateProject: [
		() => run(mutations.updateProject, { id: "p1", patch: { name: "P" } }),
		PROJECT,
	],
	deleteProject: [() => run(mutations.deleteProject, "p1"), WITH_CONVERSATIONS],
	restoreProject: [
		() => run(mutations.restoreProject, { id: "p1" }),
		WITH_CONVERSATIONS,
	],
	purgeProject: [
		() => run(mutations.purgeProject, { id: "p1" }),
		WITH_CONVERSATIONS,
	],
	createProjectDocument: [
		() => run(mutations.createProjectDocument, { projectId: "p1", name: "D" }),
		PROJECT,
	],
	uploadProjectDocument: [
		() =>
			run(mutations.uploadProjectDocument, {
				projectId: "p1",
				file: new File(["text"], "d.txt"),
			}),
		PROJECT,
	],
	updateProjectDocument: [
		() =>
			run(mutations.updateProjectDocument, {
				...document,
				patch: { name: "D" },
			}),
		PROJECT,
	],
	deleteProjectDocument: [
		() => run(mutations.deleteProjectDocument, document),
		PROJECT,
	],
	savePreset: [
		() =>
			run(mutations.savePreset, {
				id: undefined,
				name: "P",
				settings: PRESET_SETTINGS,
			}),
		CONFIG,
	],
	deletePreset: [() => run(mutations.deletePreset, "preset"), CONFIG],
	updateAppSettings: [
		() => run(mutations.updateAppSettings, { defaultPresetId: null }),
		CONFIG,
	],
	deleteProvider: [() => run(mutations.deleteProvider, "x"), CONFIG],
	updateToolOptions: [
		() => run(mutations.updateToolOptions, { name: "t", options: {} }),
		CONFIG,
	],
	createBackup: [() => run(mutations.createBackup, undefined), []],
};

// The names of the queries marked as stale; those removed count too, as they
// would be fetched anew.
function changed(): string[] {
	return Object.entries(KEYS).flatMap(([name, queryKey]) => {
		const state = queryClient.getQueryState(queryKey);
		return state === undefined || state.isInvalidated ? [name] : [];
	});
}

beforeEach(() => {
	queryClient = createQueryClient();
	for (const queryKey of Object.values(KEYS)) {
		queryClient.setQueryData(queryKey, {});
	}
});

afterEach(() => {
	queryClient.clear();
	vi.unstubAllGlobals();
});

describe("the queries fetched again after an operation", () => {
	it("is tested for every operation", () => {
		expect(Object.keys(OPERATIONS).toSorted()).toEqual(
			Object.keys(mutations).toSorted(),
		);
	});

	it.each(Object.entries(OPERATIONS))("%s", async (_, [operate, names]) => {
		mockApi(ROUTES);
		await operate();
		expect(changed().toSorted()).toEqual(names.toSorted());
	});

	// Nothing is known of what these would have created.
	const { createProject: _, regenerateTitle: __, ...others } = OPERATIONS;
	it.each(Object.entries(others))(
		"%s that failed",
		async (_, [operate, names]) => {
			const failure = () =>
				new Reply(500, { error: { code: "internal_error", message: "no" } });
			mockApi([
				["GET", /./, () => SETTINGS],
				["POST", /./, failure],
				["PATCH", /./, failure],
				["PUT", /./, failure],
				["DELETE", /./, failure],
			]);
			await expect(operate()).rejects.toThrow("no");
			expect(changed().toSorted()).toEqual(names.toSorted());
		},
	);
});

describe("purging", () => {
	it("is pending until the lists have been fetched again", async () => {
		mockApi(ROUTES);
		const refetch = deferred();
		new QueryObserver(queryClient, {
			queryKey: queryKeys.conversationList,
			staleTime: Number.POSITIVE_INFINITY,
			queryFn: async () => {
				await refetch.promise;
				return {};
			},
		}).subscribe(() => {});
		const purge = run(mutations.purgeConversation, { id: "c1" });
		const { mutationKey } = mutations.purgeConversation;
		await vi.waitFor(() =>
			expect(queryClient.isFetching({ queryKey: KEYS.list })).toBe(1),
		);
		expect(queryClient.isMutating({ mutationKey })).toBe(1);
		refetch.resolve();
		await purge;
		expect(queryClient.isMutating({ mutationKey })).toBe(0);
	});
});
