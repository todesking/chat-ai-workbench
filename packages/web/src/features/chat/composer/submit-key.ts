import type { SubmitKey } from "../../../api/types.ts";
import { isImeKeyEvent } from "../../../lib/ime.ts";

export type SubmitKeyEvent = {
	key: string;
	metaKey: boolean;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	isComposing: boolean;
	keyCode?: number;
};

export function isSubmitKey(event: SubmitKeyEvent, submitKey: SubmitKey) {
	if (event.key !== "Enter") return false;
	if (isImeKeyEvent(event)) return false;
	if (event.altKey) return false;
	const mod = event.metaKey || event.ctrlKey;
	if (submitKey === "enter") return !event.shiftKey;
	return mod && !event.shiftKey;
}

export function submitKeyHint(submitKey: SubmitKey): string {
	return submitKey === "enter" ? "Enter" : "Cmd/Ctrl + Enter";
}

export function submitKeyDescription(submitKey: SubmitKey): string {
	return submitKey === "enter"
		? "Enter to send, Shift+Enter for a new line"
		: "Cmd/Ctrl+Enter to send";
}
