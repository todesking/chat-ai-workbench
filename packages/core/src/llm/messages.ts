import type {
	ContentPart,
	FilePart,
	JsonObject,
	JsonValue,
	MessageContent,
	MessageRole,
	ToolCallPart,
	ToolResultPart,
} from "@caw/shared";
import type {
	AssistantContent,
	ModelMessage,
	ToolResultPart as ModelToolResultPart,
	ToolContent,
} from "ai";
import { isTextMediaType } from "../media-type.ts";
import { LlmConfigError } from "./errors.ts";
import type { LlmMessage, LoadBlob, LoadFile } from "./types.ts";

export type ToModelMessagesOptions = {
	loadFile?: LoadFile | undefined;
	loadBlob?: LoadBlob | undefined;
};

type ModelFilePart = {
	type: "file";
	data: Uint8Array;
	mediaType: string;
	filename?: string;
};

// The SDK's kind for a compaction of OpenAI's, the only provider whose
// compactions are recorded.
export const OPENAI_COMPACTION_KIND = "openai.compaction";

type AssistantPart = Exclude<AssistantContent, string>[number];

function isDefined<T>(value: T | undefined): value is T {
	return value !== undefined;
}

// Tool calls whose result follows them in the same message. Calls without a
// result (an interrupted reply) and results without a call are not sent.
export function pairedToolCallIds(
	content: readonly ContentPart[],
): Set<string> {
	const calls = new Set<string>();
	const paired = new Set<string>();
	for (const part of content) {
		if (part.type === "tool-call") calls.add(part.toolCallId);
		else if (part.type === "tool-result" && calls.has(part.toolCallId)) {
			paired.add(part.toolCallId);
		}
	}
	return paired;
}

// Which parts of a message are sent, by position. An undefined part is one
// that was not found. Sources are not sent: the citation markers in the text
// are, as written.
export function sentParts(
	role: MessageRole,
	content: readonly (ContentPart | undefined)[],
): boolean[] {
	if (role === "user") {
		return content.map(
			(part) => part?.type === "text" || part?.type === "file",
		);
	}
	const paired = pairedToolCallIds(content.filter(isDefined));
	const sentResults = new Set<string>();
	return content.map((part) => {
		switch (part?.type) {
			case undefined:
			case "source":
				return false;
			case "tool-call":
				return paired.has(part.toolCallId);
			case "tool-result":
				if (!paired.has(part.toolCallId) || sentResults.has(part.toolCallId)) {
					return false;
				}
				sentResults.add(part.toolCallId);
				return true;
			default:
				return true;
		}
	});
}

async function toFilePart(
	part: FilePart,
	loadFile: LoadFile | undefined,
): Promise<ModelFilePart> {
	if (loadFile === undefined) {
		throw new LlmConfigError("A file loader is required for file parts");
	}
	return {
		type: "file",
		data: await loadFile(part),
		mediaType: part.mediaType,
		...(part.filename === undefined ? {} : { filename: part.filename }),
	};
}

function escapeAttribute(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;");
}

// The media type of a file part without parameters, in lower case.
export function fileMediaType(part: FilePart): string {
	return part.mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

// Whether a user message sends the file as text (`textAttachment`) rather
// than as a file part.
export function isTextAttachment(part: FilePart): boolean {
	return isTextMediaType(fileMediaType(part));
}

// A text file attached by the user is sent as text, as some providers take
// no text in file parts.
export function textAttachment(part: FilePart, text: string): string {
	const filename =
		part.filename === undefined
			? ""
			: ` filename="${escapeAttribute(part.filename)}"`;
	return `<attachment${filename} media-type="${escapeAttribute(fileMediaType(part))}">\n${text}\n</attachment>`;
}

async function toTextAttachmentPart(
	part: FilePart,
	loadFile: LoadFile | undefined,
) {
	if (loadFile === undefined) {
		throw new LlmConfigError("A file loader is required for file parts");
	}
	const text = new TextDecoder().decode(await loadFile(part));
	return { type: "text" as const, text: textAttachment(part, text) };
}

// For a part `sentParts` never selects.
function notSent(part: ContentPart): Error {
	return new Error(`Not a part to send: ${part.type}`);
}

async function toUserPart(part: ContentPart, loadFile: LoadFile | undefined) {
	switch (part.type) {
		case "text":
			return { type: "text" as const, text: part.text };
		case "file":
			return isTextAttachment(part)
				? toTextAttachmentPart(part, loadFile)
				: toFilePart(part, loadFile);
		case "reasoning":
		case "tool-call":
		case "tool-result":
		case "source":
		case "compaction":
			throw notSent(part);
	}
}

export function isJsonObject(value: JsonValue): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Inputs the model sent as unparsable text are kept as a string, which
// providers reject in a tool call; an empty input is sent instead.
export function sentToolCallInput(part: ToolCallPart): JsonObject {
	return isJsonObject(part.input) ? part.input : {};
}

function toToolCallPart(part: ToolCallPart): AssistantPart {
	return {
		type: "tool-call",
		toolCallId: part.toolCallId,
		toolName: part.toolName,
		input: sentToolCallInput(part),
		...(part.providerExecuted === true ? { providerExecuted: true } : {}),
		...(part.providerMetadata === undefined
			? {}
			: { providerOptions: part.providerMetadata }),
	};
}

async function toAssistantPart(
	part: Exclude<ContentPart, ToolResultPart>,
	loadFile: LoadFile | undefined,
): Promise<AssistantPart> {
	switch (part.type) {
		case "text":
		case "reasoning":
			// Sent back as is so providers can verify e.g. thinking signatures.
			return {
				type: part.type,
				text: part.text,
				...(part.providerMetadata === undefined
					? {}
					: { providerOptions: part.providerMetadata }),
			};
		case "file":
			return toFilePart(part, loadFile);
		case "tool-call":
			return toToolCallPart(part);
		case "compaction":
			return {
				type: "custom",
				kind: OPENAI_COMPACTION_KIND,
				providerOptions: part.providerMetadata,
			};
		case "source":
			throw notSent(part);
	}
}

// The output JSON as text, followed by the body text when there is one. The
// raw blob is never sent.
export function toolResultTexts(
	part: ToolResultPart,
	bodyText: string | undefined,
): string[] {
	const texts = [JSON.stringify(part.output)];
	if (bodyText !== undefined) texts.push(bodyText);
	return texts;
}

async function toToolResultPart(
	part: ToolResultPart,
	loadBlob: LoadBlob | undefined,
): Promise<ModelToolResultPart> {
	let bodyText: string | undefined;
	if (part.body !== undefined) {
		if (loadBlob === undefined) {
			throw new LlmConfigError(
				"A blob loader is required for tool results with a body",
			);
		}
		bodyText = new TextDecoder().decode(await loadBlob(part.body.blobHash));
	}
	// One text: several content parts become several responses to one call for
	// Google models before Gemini 3, and escaped JSON for openai-compatible.
	const value = toolResultTexts(part, bodyText).join("\n\n");
	return {
		type: "tool-result",
		toolCallId: part.toolCallId,
		toolName: part.toolName,
		// error-text lets providers flag the result as an error (Anthropic's
		// is_error).
		output: { type: part.isError ? "error-text" : "text", value },
	};
}

// The result of a call the provider ran, for the assistant message. As text,
// the SDK could not turn it back into the provider's item.
function toHostedResultPart(part: ToolResultPart): AssistantPart {
	return {
		type: "tool-result",
		toolCallId: part.toolCallId,
		toolName: part.toolName,
		output: { type: "json", value: part.output },
	};
}

// Splits the sent parts of an assistant message at its tool results:
// [reasoning, text, call A, result A, text] becomes
// assistant [reasoning, text, call A], tool [result A], assistant [text].
// The results of calls the provider ran stay in the assistant message.
async function toAssistantMessages(
	content: MessageContent,
	options: ToModelMessagesOptions,
): Promise<ModelMessage[]> {
	const result: ModelMessage[] = [];
	let assistant: AssistantPart[] = [];
	let tool: ToolContent = [];
	const flush = () => {
		if (assistant.length > 0) {
			result.push({ role: "assistant", content: assistant });
		}
		if (tool.length > 0) result.push({ role: "tool", content: tool });
		assistant = [];
		tool = [];
	};
	for (const part of content) {
		if (part.type === "tool-result") {
			if (part.providerExecuted !== true) {
				tool.push(await toToolResultPart(part, options.loadBlob));
				continue;
			}
			if (tool.length > 0) flush();
			assistant.push(toHostedResultPart(part));
			continue;
		}
		const converted = await toAssistantPart(part, options.loadFile);
		if (tool.length > 0) flush();
		assistant.push(converted);
	}
	flush();
	return result;
}

export async function toModelMessages(
	messages: readonly LlmMessage[],
	options: ToModelMessagesOptions = {},
): Promise<ModelMessage[]> {
	const result: ModelMessage[] = [];
	for (const message of messages) {
		const sent = sentParts(message.role, message.content);
		const parts = message.content.filter((_, index) => sent[index]);
		if (message.role === "user") {
			const content = await Promise.all(
				parts.map((part) => toUserPart(part, options.loadFile)),
			);
			result.push({ role: "user", content });
		} else {
			result.push(...(await toAssistantMessages(parts, options)));
		}
	}
	return result;
}
