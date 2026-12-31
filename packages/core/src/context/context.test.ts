import {
	type ContentPart,
	type ContextTool,
	type ModelContext,
	ModelContextSchema,
	type ProjectContext,
	ResolvedModelContextSchema,
	type ToolResultPart,
} from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	type BuildContextInput,
	buildModelContext,
	type ContextInputMessage,
} from "./build.ts";
import { CITATION_INSTRUCTIONS } from "./citation-instructions.ts";
import { projectSystemPrompt } from "./project-system.ts";
import {
	type ContextPartReader,
	renderModelContext,
	renderSystem,
} from "./render.ts";
import { resolveModelContext } from "./resolve.ts";
import { TITLE_REQUEST } from "./title-request.ts";

const HASH = "a".repeat(64);

const toolResult: ToolResultPart = {
	type: "tool-result",
	toolCallId: "call_1",
	toolName: "web_fetch",
	isError: false,
	output: { url: "https://example.com" },
	body: { blobHash: HASH, mediaType: "text/markdown" },
	raw: { blobHash: HASH, mediaType: "text/html" },
};

const citedToolResult: ToolResultPart = {
	...toolResult,
	sources: [{ sourceId: "turn0url0", url: "https://example.com" }],
};

const messages: ContextInputMessage[] = [
	{
		id: "m1",
		role: "user",
		content: [
			{ type: "file", blobHash: HASH, mediaType: "image/png" },
			{ type: "text", text: "Hi" },
		],
		provider: null,
	},
	{
		id: "m2",
		role: "assistant",
		provider: "p",
		content: [
			{ type: "reasoning", text: "Thinking" },
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
			},
			toolResult,
			{ type: "text", text: "Hello" },
		],
	},
	{
		id: "m3",
		role: "user",
		content: [{ type: "text", text: "More" }],
		provider: null,
	},
];

const tool: ContextTool = {
	name: "web_fetch",
	description: "Fetch a page",
	inputSchema: { type: "object", properties: { url: { type: "string" } } },
};

const project: ProjectContext = {
	projectId: "p1",
	name: "Project",
	instructions: "Answer in French.",
	documents: [
		{ id: "d1", name: "notes.md", mediaType: "text/markdown", chars: 42 },
	],
	tools: ["search_project_documents", "read_project_document"],
};

function input(overrides: Partial<BuildContextInput> = {}): BuildContextInput {
	return {
		purpose: "reply",
		provider: "p",
		messages,
		system: "Be brief.",
		projectContext: null,
		tools: [],
		toolChoice: "auto",
		supportsCompaction: true,
		hasHostedTool: () => false,
		findTool: (name) => (name === tool.name ? tool : undefined),
		givesSources: () => false,
		toolsInExtraBody: false,
		output: [],
		...overrides,
	};
}

function reader(output: ContentPart[] = []): ContextPartReader {
	const byId = new Map(messages.map((message) => [message.id, message]));
	return {
		messagePart: (id, index) => byId.get(id)?.content[index],
		outputPart: (index) => output[index],
	};
}

function build(overrides: Partial<BuildContextInput> = {}): ModelContext {
	const context = buildModelContext(input(overrides));
	expect(ModelContextSchema.parse(context)).toEqual(context);
	return context;
}

describe("buildModelContext", () => {
	it("refers to every part of the input messages for a reply", () => {
		const context = build();
		expect(context).toEqual({
			system: [{ source: "settings", text: "Be brief." }],
			tools: [tool],
			toolChoice: "none",
			messages: [
				{
					role: "user",
					parts: [
						{ ref: { message: "m1", part: 0 } },
						{ ref: { message: "m1", part: 1 } },
					],
				},
				{
					role: "assistant",
					parts: [0, 1, 2, 3].map((part) => ({
						ref: { message: "m2", part },
					})),
				},
				{ role: "user", parts: [{ ref: { message: "m3", part: 0 } }] },
			],
		});
		expect(renderModelContext(context, reader())).toEqual({
			system: "Be brief.",
			messages: messages.map(({ role, content }) => ({ role, content })),
			tools: [tool],
			toolChoice: "none",
		});
	});

	it("omits the reasoning of messages another provider wrote", () => {
		const omitted = (context: ModelContext) =>
			context.messages.flatMap(({ parts }) =>
				parts.flatMap(({ ref, treatment }) =>
					treatment === undefined ? [] : [{ ref, treatment }],
				),
			);
		const output: ContentPart = { type: "reasoning", text: "Own" };
		const context = build({ provider: "other", output: [output] });
		expect(omitted(context)).toEqual([
			{ ref: { message: "m2", part: 0 }, treatment: { type: "omitted" } },
		]);
		expect(renderModelContext(context, reader([output])).messages).toEqual([
			{ role: "user", content: messages[0]?.content },
			{ role: "assistant", content: messages[1]?.content.slice(1) },
			{ role: "user", content: messages[2]?.content },
			{ role: "assistant", content: [output] },
		]);

		expect(omitted(build())).toEqual([]);
		// Without a generation, e.g. imported.
		expect(
			omitted(
				build({
					messages: messages.map((message) => ({ ...message, provider: null })),
				}),
			),
		).toEqual([]);
	});

	it("sends the calls a provider ran only back to it", () => {
		const hosted = { toolCallId: "ws_1", toolName: "web_search" };
		const content: ContentPart[] = [
			{ type: "tool-call", ...hosted, input: {}, providerExecuted: true },
			{
				type: "tool-result",
				...hosted,
				isError: false,
				output: {},
				providerExecuted: true,
			},
			{ type: "text", text: "Found" },
		];
		const sentParts = (
			writtenBy: string | null,
			overrides: Partial<BuildContextInput> = {},
		) => {
			const context = build({
				messages: [
					{ id: "a", role: "assistant", content, provider: writtenBy },
				],
				hasHostedTool: (name) => name === "web_search",
				...overrides,
			});
			// They need no definition.
			expect(context.tools).toEqual([]);
			return context.messages[0]?.parts.flatMap(({ treatment }, index) =>
				treatment === undefined ? [index] : [],
			);
		};
		expect(sentParts("p")).toEqual([0, 1, 2]);
		expect(sentParts("p", { hasHostedTool: () => false })).toEqual([2]);
		expect(sentParts("other")).toEqual([2]);
		expect(sentParts(null)).toEqual([2]);
	});

	it("records the options of a hosted tool", () => {
		const hosted: ContextTool = {
			name: "web_search",
			description: "Search",
			inputSchema: { type: "object", properties: {} },
			hosted: { options: { country: "JP" } },
		};
		const context = build({ tools: [hosted] });
		expect(context.tools).toEqual([hosted]);
		expect(renderModelContext(context, reader()).tools).toEqual([hosted]);
		expect(resolveModelContext(context, reader()).tools).toEqual([hosted]);
	});

	it("puts the project's sections after the settings' system prompt", () => {
		const context = build({ projectContext: project });
		expect(context.system.map((section) => section.source)).toEqual([
			"settings",
			"project_name",
			"project_instructions",
			"project_documents",
		]);
		expect(context.system[1]?.text).toBe(
			"<project_name>\nProject\n</project_name>",
		);
		expect(context.system[2]?.text).toBe(
			"<project_instructions>\nAnswer in French.\n</project_instructions>",
		);
		expect(context.system[3]?.text).toContain(
			"- d1: notes.md (text/markdown, 42 chars)",
		);
		expect(renderModelContext(context, reader()).system).toBe(
			projectSystemPrompt("Be brief.", project),
		);
	});

	it("gives the name of a project without instructions and documents", () => {
		expect(
			build({
				system: "  \n",
				projectContext: {
					...project,
					instructions: null,
					documents: [],
					tools: [],
				},
			}).system,
		).toEqual([
			{
				source: "project_name",
				text: "<project_name>\nProject\n</project_name>",
			},
		]);
	});

	it("has no project sections without a project", () => {
		expect(build().system).toEqual([{ source: "settings", text: "Be brief." }]);
	});

	it("leaves blank sections out", () => {
		expect(build({ system: "  \n" }).system).toEqual([]);
		expect(build({ system: undefined }).system).toEqual([]);
	});

	describe("citation instructions", () => {
		const citations = { source: "citations", text: CITATION_INSTRUCTIONS };
		const settings = { source: "settings", text: "Be brief." };
		const givesSources = (name: string) => name === tool.name;
		const cited = messages.map((message) => ({
			...message,
			content: message.content.map((part) =>
				part === toolResult ? citedToolResult : part,
			),
		}));

		it("come last when a tool that gives sources is enabled", () => {
			const context = build({
				projectContext: project,
				tools: [tool],
				givesSources,
			});
			expect(context.system.map(({ source }) => source)).toEqual([
				"settings",
				"project_name",
				"project_instructions",
				"project_documents",
				"citations",
			]);
			expect(context.system.at(-1)).toEqual(citations);
			expect(build({ system: undefined, tools: [tool], givesSources })).toEqual(
				expect.objectContaining({ system: [citations] }),
			);
		});

		it("are there when a tool result sent from the history has sources", () => {
			expect(build({ messages: cited }).system).toEqual([settings, citations]);
		});

		it("are left out without either", () => {
			expect(build({ tools: [tool] }).system).toEqual([settings]);
			// The definitions of tools called earlier do not count.
			expect(build({ givesSources }).system).toEqual([settings]);
			const compacted = cited.map((message) =>
				message.id === "m3"
					? {
							...message,
							role: "assistant" as const,
							content: [{ type: "compaction" as const, providerMetadata: {} }],
							provider: "p",
						}
					: message,
			);
			expect(build({ messages: compacted }).system).toEqual([settings]);
		});

		it("are left out for a title", () => {
			expect(
				build({
					purpose: "title",
					messages: cited,
					tools: [tool],
					givesSources,
				}).system,
			).toEqual([settings]);
		});

		it("do not depend on the output so far", () => {
			const compaction: ContentPart = {
				type: "compaction",
				providerMetadata: {},
			};
			expect(build({ messages: cited, output: [compaction] }).system).toEqual([
				settings,
				citations,
			]);
			expect(build({ output: [citedToolResult] }).system).toEqual([settings]);
		});
	});

	it("adds the generation's output as a last assistant message", () => {
		const output: ContentPart[] = [
			{ type: "text", text: "Let me check." },
			{
				type: "tool-call",
				toolCallId: "call_2",
				toolName: "web_fetch",
				input: {},
			},
		];
		const context = build({
			tools: [tool],
			toolChoice: "none",
			output,
		});
		expect(context.tools).toEqual([tool]);
		expect(context.toolChoice).toBe("none");
		expect(context.messages.at(-1)).toEqual({
			role: "assistant",
			parts: [{ ref: { output: 0 } }, { ref: { output: 1 } }],
		});
		const rendered = renderModelContext(context, reader(output));
		expect(rendered.messages.at(-1)).toEqual({
			role: "assistant",
			content: output,
		});
		expect(rendered.tools).toEqual([tool]);
		expect(rendered.toolChoice).toBe("none");
	});

	it("has no tool choice without tools", () => {
		const context = build({
			messages: messages.filter(({ role }) => role === "user"),
			toolChoice: "none",
		});
		expect(context.tools).toEqual([]);
		expect(context).not.toHaveProperty("toolChoice");
	});

	describe("tools of earlier calls", () => {
		const call = (toolCallId: string, toolName: string): ContentPart => ({
			type: "tool-call",
			toolCallId,
			toolName,
			input: {},
		});
		const result = (toolCallId: string, toolName: string): ContentPart => ({
			type: "tool-result",
			toolCallId,
			toolName,
			isError: false,
			output: null,
		});
		const reply = (
			id: string,
			content: ContentPart[],
		): ContextInputMessage => ({
			id,
			role: "assistant",
			content,
			provider: "p",
		});

		it("are defined once each, in the order of the calls, not to be called", () => {
			const context = build({
				messages: [
					reply("a", [call("1", "web.run"), result("1", "web.run")]),
					reply("b", [
						call("2", "web_fetch"),
						call("3", "web.run"),
						result("2", "web_fetch"),
						result("3", "web.run"),
					]),
				],
			});
			expect(context.tools).toEqual([
				{
					name: "web.run",
					description: "A tool used earlier in the conversation.",
					inputSchema: { type: "object", properties: {} },
				},
				tool,
			]);
			expect(context.toolChoice).toBe("none");
		});

		it("are left out when their calls are not sent", () => {
			const context = build({
				messages: [
					reply("a", [call("1", "web_fetch")]),
					reply("b", [result("1", "web_fetch")]),
					// Not sent in user messages.
					{
						...reply("c", [call("2", "web_fetch"), result("2", "web_fetch")]),
						role: "user",
					},
				],
			});
			expect(context.tools).toEqual([]);
			expect(context).not.toHaveProperty("toolChoice");
		});

		it("are left out when the model may call other tools", () => {
			const other = { ...tool, name: "other" };
			const context = build({ tools: [other] });
			expect(context.tools).toEqual([other]);
			expect(context.toolChoice).toBe("auto");
		});

		it("are left out when extraBody sets the tools", () => {
			const context = build({ toolsInExtraBody: true });
			expect(context.tools).toEqual([]);
			expect(context).not.toHaveProperty("toolChoice");
		});

		it("are left out for a title", () => {
			const context = build({ purpose: "title" });
			expect(context.tools).toEqual([]);
			expect(context).not.toHaveProperty("toolChoice");
		});
	});

	describe("compactions", () => {
		const compaction = (id: string): ContentPart => ({
			type: "compaction",
			providerMetadata: { openai: { itemId: id, encryptedContent: "enc" } },
		});
		const text = (value: string): ContentPart => ({
			type: "text",
			text: value,
		});
		const call = (toolCallId: string, hosted = false): ContentPart => ({
			type: "tool-call",
			toolCallId,
			toolName: hosted ? "web_search" : "web_fetch",
			input: {},
			...(hosted ? { providerExecuted: true } : {}),
		});
		const result = (toolCallId: string, hosted = false): ContentPart => ({
			type: "tool-result",
			toolCallId,
			toolName: hosted ? "web_search" : "web_fetch",
			isError: false,
			output: null,
			...(hosted ? { providerExecuted: true } : {}),
		});
		const user = (id: string): ContextInputMessage => ({
			id,
			role: "user",
			content: [text(id)],
			provider: null,
		});
		const reply = (
			id: string,
			content: ContentPart[],
			provider: string | null = "p",
		): ContextInputMessage => ({ id, role: "assistant", content, provider });
		// How each part is sent, by message: "sent" or its treatment.
		const treatments = (overrides: Partial<BuildContextInput>) =>
			build({ hasHostedTool: () => true, ...overrides }).messages.map(
				({ parts }) => parts.map(({ treatment }) => treatment?.type ?? "sent"),
			);

		it("stand for everything before the last one, the system prompt aside", () => {
			const history = [
				user("u1"),
				reply("a1", [compaction("c1"), text("A"), compaction("c2")]),
				user("u2"),
				reply("a2", [
					{ type: "reasoning", text: "R" },
					compaction("c3"),
					text("B"),
				]),
				user("u3"),
			];
			expect(treatments({ messages: history })).toEqual([
				["compacted"],
				["compacted", "compacted", "compacted"],
				["compacted"],
				["compacted", "sent", "sent"],
				["sent"],
			]);
			const context = build({ messages: history, tools: [tool] });
			expect(context.system).toEqual([
				{ source: "settings", text: "Be brief." },
			]);
			expect(context.tools).toEqual([tool]);
			const byId = new Map(history.map((message) => [message.id, message]));
			expect(
				renderModelContext(context, {
					messagePart: (id, index) => byId.get(id)?.content[index],
					outputPart: () => undefined,
				}).messages,
			).toEqual([
				{ role: "assistant", content: [compaction("c3"), text("B")] },
				{ role: "user", content: [text("u3")] },
			]);
		});

		it("count in the generation's own output", () => {
			expect(
				treatments({
					messages: [user("u1"), reply("a1", [compaction("c1")]), user("u2")],
					output: [compaction("c2"), call("1"), result("1")],
				}),
			).toEqual([
				["compacted"],
				["compacted"],
				["compacted"],
				["sent", "sent", "sent"],
			]);
		});

		it("leave the calls whose result comes after them", () => {
			const parts = [
				call("1"),
				result("1"),
				call("2"),
				call("3"),
				call("4"),
				compaction("c1"),
				result("2"),
				result("3"),
			];
			const expected = [
				"compacted",
				"compacted",
				"sent",
				"sent",
				// Without a result.
				"compacted",
				"sent",
				"sent",
				"sent",
			];
			expect(treatments({ messages: [user("u")], output: parts })).toEqual([
				["compacted"],
				expected,
			]);
			const messages = [reply("a", parts), user("u")];
			expect(treatments({ messages })).toEqual([expected, ["sent"]]);
			// Such calls need their definition when no tool is enabled.
			expect(build({ messages }).tools).toEqual([tool]);
			expect(
				build({
					messages: [
						reply("a", [call("1"), result("1"), compaction("c1")]),
						user("u"),
					],
				}).tools,
			).toEqual([]);
		});

		it("treat the calls the provider ran like the others", () => {
			expect(
				treatments({
					messages: [
						reply("a", [
							call("1", true),
							result("1", true),
							call("2", true),
							compaction("c1"),
							result("2", true),
							call("3", true),
							result("3", true),
						]),
						user("u"),
					],
				}),
			).toEqual([
				["compacted", "compacted", "sent", "sent", "sent", "sent", "sent"],
				["sent"],
			]);
		});

		it("are left out, with the whole history sent, where they cannot be used", () => {
			const history = (provider: string | null) => [
				user("u1"),
				reply("a1", [text("A"), compaction("c1"), text("B")], provider),
				user("u2"),
			];
			const whole = [["sent"], ["sent", "omitted", "sent"], ["sent"]];
			// Written by another provider, or by hand.
			expect(treatments({ messages: history("other") })).toEqual(whole);
			expect(treatments({ messages: history(null) })).toEqual(whole);
			// The provider's type was changed.
			expect(
				treatments({ messages: history("p"), supportsCompaction: false }),
			).toEqual(whole);
			// Of two, the one that can be used counts.
			expect(
				treatments({
					messages: [
						...history("p"),
						reply("a2", [compaction("c2")], "other"),
						user("u3"),
					],
				}),
			).toEqual([
				["compacted"],
				["compacted", "sent", "sent"],
				["sent"],
				["omitted"],
				["sent"],
			]);
		});

		it("are left out for a title, which reads the whole history", () => {
			expect(
				treatments({
					purpose: "title",
					messages: [user("u1"), reply("a1", [text("A"), compaction("c1")])],
				}),
			).toEqual([["sent"], ["sent", "omitted"], ["sent"]]);
		});
	});

	it("omits all but text and files for a title and asks for the title", () => {
		const context = build({ purpose: "title" });
		expect(context.messages[1]).toEqual({
			role: "assistant",
			parts: [
				{ ref: { message: "m2", part: 0 }, treatment: { type: "omitted" } },
				{ ref: { message: "m2", part: 1 }, treatment: { type: "omitted" } },
				{ ref: { message: "m2", part: 2 }, treatment: { type: "omitted" } },
				{ ref: { message: "m2", part: 3 } },
			],
		});
		expect(context.messages.at(-1)).toEqual({
			role: "user",
			parts: [{ ref: { inline: { type: "text", text: TITLE_REQUEST } } }],
		});
		expect(renderModelContext(context, reader()).messages).toEqual([
			{ role: "user", content: messages[0]?.content },
			{ role: "assistant", content: [{ type: "text", text: "Hello" }] },
			{ role: "user", content: [{ type: "text", text: "More" }] },
			{ role: "user", content: [{ type: "text", text: TITLE_REQUEST }] },
		]);
	});
});

describe("renderModelContext", () => {
	const context = (parts: ModelContext["messages"][number]["parts"]) => ({
		system: [],
		tools: [],
		messages: [
			{ role: "user" as const, parts: [{ ref: { message: "m3", part: 0 } }] },
			{ role: "assistant" as const, parts },
		],
	});

	it("sends an elided tool result's placeholder as its output", () => {
		const rendered = renderModelContext(
			context([
				{
					ref: { message: "m2", part: 2 },
					treatment: { type: "elided", placeholder: "[Fetched page]" },
				},
			]),
			{ ...reader(), messagePart: () => citedToolResult },
		);
		expect(rendered.messages[1]?.content).toEqual([
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "web_fetch",
				isError: false,
				output: "[Fetched page]",
			},
		]);
	});

	it("sends other elided parts as text", () => {
		const rendered = renderModelContext(
			context([
				{
					ref: { message: "m2", part: 3 },
					treatment: { type: "elided", placeholder: "[Earlier answer]" },
				},
			]),
			reader(),
		);
		expect(rendered.messages[1]?.content).toEqual([
			{ type: "text", text: "[Earlier answer]" },
		]);
	});

	it("leaves out parts that are not found", () => {
		const rendered = renderModelContext(
			context([
				{ ref: { message: "gone", part: 0 } },
				{ ref: { message: "m2", part: 9 } },
				{ ref: { output: 0 } },
				{ ref: { message: "m2", part: 3 } },
			]),
			reader(),
		);
		expect(rendered.messages[1]?.content).toEqual([
			{ type: "text", text: "Hello" },
		]);
	});

	it("drops messages without parts to send", () => {
		const rendered = renderModelContext(
			context([
				{ ref: { message: "m2", part: 0 }, treatment: { type: "omitted" } },
				{ ref: { message: "gone", part: 0 } },
			]),
			reader(),
		);
		expect(rendered.messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "More" }] },
		]);
		expect(
			renderModelContext(
				{ ...context([]), messages: [{ role: "user", parts: [] }] },
				reader(),
			).messages,
		).toEqual([]);
	});
});

describe("resolveModelContext", () => {
	it("gives each part with its reference and treatment, by message", () => {
		const output: ContentPart[] = [{ type: "text", text: "So far" }];
		const context = build({
			purpose: "title",
			messages: messages.slice(0, 2),
			output,
		});
		const resolved = resolveModelContext(context, reader(output));
		expect(ResolvedModelContextSchema.parse(resolved)).toEqual(resolved);
		expect(resolved.system).toEqual(context.system);
		expect(resolved.messages).toEqual([
			{
				role: "user",
				messageId: "m1",
				parts: [
					{
						ref: { message: "m1", part: 0 },
						part: messages[0]?.content[0],
					},
					{ ref: { message: "m1", part: 1 }, part: messages[0]?.content[1] },
				],
			},
			{
				role: "assistant",
				messageId: "m2",
				parts: (messages[1]?.content ?? []).map((part, index) => ({
					ref: { message: "m2", part: index },
					...(part.type === "text" ? {} : { treatment: { type: "omitted" } }),
					// Resolved whatever the treatment.
					part,
				})),
			},
			{
				role: "assistant",
				messageId: null,
				parts: [{ ref: { output: 0 }, part: { type: "text", text: "So far" } }],
			},
			{
				role: "user",
				messageId: null,
				parts: [
					{
						ref: { inline: { type: "text", text: TITLE_REQUEST } },
						part: { type: "text", text: TITLE_REQUEST },
					},
				],
			},
		]);
	});

	it("gives null for parts that are not found", () => {
		const context: ModelContext = {
			system: [],
			tools: [tool],
			toolChoice: "none",
			messages: [
				{
					role: "user",
					parts: [
						{ ref: { message: "gone", part: 0 } },
						{ ref: { message: "m3", part: 5 } },
					],
				},
				{ role: "assistant", parts: [{ ref: { output: 3 } }] },
			],
		};
		const resolved = resolveModelContext(context, reader());
		expect(resolved.tools).toEqual([tool]);
		expect(resolved.toolChoice).toBe("none");
		expect(resolved.messages).toEqual([
			{
				role: "user",
				messageId: "gone",
				parts: [
					{ ref: { message: "gone", part: 0 }, part: null },
					{ ref: { message: "m3", part: 5 }, part: null },
				],
			},
			{
				role: "assistant",
				messageId: null,
				parts: [{ ref: { output: 3 }, part: null }],
			},
		]);
	});
});

describe("system sections", () => {
	it("join to the project system prompt", () => {
		const cases: [string | undefined, ProjectContext | null][] = [
			[undefined, null],
			["Be brief.", null],
			["  ", project],
			[undefined, project],
			["Be brief.", project],
			["Be brief.", { ...project, instructions: null }],
			["Be brief.", { ...project, documents: [], tools: [] }],
		];
		for (const [system, projectContext] of cases) {
			const context = build({ system, projectContext });
			expect(renderSystem(context.system)).toBe(
				projectSystemPrompt(system, projectContext),
			);
		}
		expect(
			renderSystem(build({ projectContext: project }).system)?.split("\n\n"),
		).toEqual(build({ projectContext: project }).system.map((s) => s.text));
	});
});
