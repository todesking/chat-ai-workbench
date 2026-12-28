import {
	type FilePart,
	FilePartSchema,
	type JsonObject,
	JsonObjectSchema,
	type JsonValue,
} from "@caw/shared";
import { readStored, writeStored } from "../../../lib/storage.ts";
import { isEmptyPatch } from "../../settings/settings-patch.ts";

// Unsent messages, kept in sessionStorage so that they survive leaving the
// page and reloading it, and are dropped when the tab is closed.

export type Draft = {
	text: string;
	files: readonly FilePart[];
	// The changes to the generation settings, as a merge patch.
	settings: JsonObject;
};

const PREFIX = "caw:draft:";
// Where the text alone was kept before, as it is.
const TEXT_PREFIX = "caw:composer-draft:";

const EMPTY: Draft = { text: "", files: [], settings: {} };

export const HOME_DRAFT_KEY = `${PREFIX}home`;

export function projectDraftKey(projectId: string): string {
	return `${PREFIX}project:${projectId}`;
}

export function conversationDraftKey(conversationId: string): string {
	return `${PREFIX}conversation:${conversationId}`;
}

export function asideDraftKey(
	conversationId: string,
	asideRootId: string,
): string {
	return `${PREFIX}aside:${conversationId}:${asideRootId}`;
}

function textKey(key: string): string {
	return key.replace(PREFIX, TEXT_PREFIX);
}

function parseFiles(value: JsonValue | undefined): FilePart[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item) => {
		const part = FilePartSchema.safeParse(item);
		return part.success ? [part.data] : [];
	});
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

// Leaves out what does not have the expected shape.
function parseDraft(stored: string): Draft | undefined {
	const draft = JsonObjectSchema.safeParse(parseJson(stored));
	if (!draft.success) return undefined;
	const { text, files, settings } = draft.data;
	const patch = JsonObjectSchema.safeParse(settings);
	return {
		text: typeof text === "string" ? text : "",
		files: parseFiles(files),
		settings: patch.success ? patch.data : {},
	};
}

export function readDraft(key: string): Draft | undefined {
	const stored = readStored("session", key);
	if (stored !== undefined) return parseDraft(stored);
	const text = readStored("session", textKey(key));
	return text === undefined ? undefined : { ...EMPTY, text };
}

// Leaves the other parts of the draft as they are.
export function updateDraft(key: string, changes: Partial<Draft>): void {
	const draft = { ...(readDraft(key) ?? EMPTY), ...changes };
	const empty =
		draft.text === "" &&
		draft.files.length === 0 &&
		isEmptyPatch(draft.settings);
	writeStored("session", textKey(key), undefined);
	writeStored("session", key, empty ? undefined : JSON.stringify(draft));
}

export function removeDraft(key: string): void {
	updateDraft(key, EMPTY);
}
