import type { ModelMessage } from "ai";
import type { ContentPart, FilePart } from "../db/json.ts";
import { LlmConfigError } from "./errors.ts";
import type { LlmMessage, LoadFile } from "./types.ts";

type ModelFilePart = {
	type: "file";
	data: Uint8Array;
	mediaType: string;
	filename?: string;
};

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

async function toUserPart(part: ContentPart, loadFile: LoadFile | undefined) {
	switch (part.type) {
		case "text":
			return { type: "text" as const, text: part.text };
		case "file":
			return toFilePart(part, loadFile);
		case "reasoning":
		case "tool-call":
		case "tool-result":
			return undefined;
	}
}

async function toAssistantPart(
	part: ContentPart,
	loadFile: LoadFile | undefined,
) {
	switch (part.type) {
		case "text":
			return { type: "text" as const, text: part.text };
		case "file":
			return toFilePart(part, loadFile);
		case "reasoning":
			// Sent back as is so providers can verify e.g. thinking signatures.
			return {
				type: "reasoning" as const,
				text: part.text,
				...(part.providerMetadata === undefined
					? {}
					: { providerOptions: part.providerMetadata }),
			};
		case "tool-call":
		case "tool-result":
			// Not sent to the model yet.
			return undefined;
	}
}

function isDefined<T>(value: T | undefined): value is T {
	return value !== undefined;
}

export async function toModelMessages(
	messages: readonly LlmMessage[],
	loadFile?: LoadFile,
): Promise<ModelMessage[]> {
	const result: ModelMessage[] = [];
	for (const message of messages) {
		if (message.role === "user") {
			const content = await Promise.all(
				message.content.map((part) => toUserPart(part, loadFile)),
			);
			result.push({ role: "user", content: content.filter(isDefined) });
		} else {
			const content = await Promise.all(
				message.content.map((part) => toAssistantPart(part, loadFile)),
			);
			result.push({ role: "assistant", content: content.filter(isDefined) });
		}
	}
	return result;
}
