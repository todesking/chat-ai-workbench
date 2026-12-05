import type { SubmitKey } from "./api-types.ts";

export type SubmitKeyEvent = {
	key: string;
	metaKey: boolean;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	isComposing: boolean;
	keyCode?: number;
};

// Safari reports the Enter that commits an IME conversion with
// isComposing = false but keyCode 229.
const IME_KEY_CODE = 229;

export function isSubmitKey(event: SubmitKeyEvent, submitKey: SubmitKey) {
	if (event.key !== "Enter") return false;
	if (event.isComposing || event.keyCode === IME_KEY_CODE) return false;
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
