import type {
	ChangeEvent,
	ClipboardEvent,
	KeyboardEvent,
	SubmitEvent,
} from "react";
import type { SubmitKey } from "../../lib/api-types.ts";
import type { MessageInput } from "../../lib/chat-api.ts";
import { isImeKeyEvent } from "../../lib/ime.ts";
import { isSubmitKey } from "../../lib/submit-key.ts";
import { pastedFiles, useFileDrop } from "./use-attachments.ts";
import type { ComposerInput } from "./use-composer-input.ts";
import { useUrlCleaningPaste } from "./use-url-cleaning-paste.ts";

type MessageFormOptions = {
	input: ComposerInput;
	submitKey: SubmitKey;
	// Takes no files and does not send.
	disabled?: boolean;
	// Only does not send: the message can still be written.
	blocked?: boolean;
	// Rejecting keeps the text and the files so they can be sent again.
	onSubmit: (input: MessageInput) => Promise<unknown>;
	// Undefined while Escape has nothing to do, which leaves the event alone.
	onEscape?: () => void;
};

// What the forms that write a message share: pasting, dropping files and
// sending. `formProps` and `textareaProps` go on the form and its text box.
export function useMessageForm({
	input,
	submitKey,
	disabled = false,
	blocked = false,
	onSubmit,
	onEscape,
}: MessageFormOptions) {
	const { text, changeText, attachments, submitting } = input;
	const onUrlPaste = useUrlCleaningPaste(changeText);
	const drop = useFileDrop(attachments.add, disabled || submitting);
	const canSubmit =
		(text.trim() !== "" || attachments.parts.length > 0) &&
		!attachments.uploading &&
		!submitting &&
		!blocked &&
		!disabled;

	const submit = async () => {
		if (canSubmit) await input.submit(onSubmit);
	};

	return {
		canSubmit,
		submit,
		dragging: drop.dragging,
		formProps: {
			...drop.handlers,
			onSubmit: (event: SubmitEvent<HTMLFormElement>) => {
				event.preventDefault();
				// From a form in a portal inside this one.
				if (event.target !== event.currentTarget) return;
				void submit();
			},
		},
		textareaProps: {
			value: text,
			onChange: (event: ChangeEvent<HTMLTextAreaElement>) =>
				changeText(event.target.value),
			onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
				const files = pastedFiles(event);
				if (files.length === 0) {
					onUrlPaste(event);
					return;
				}
				event.preventDefault();
				if (!disabled && !submitting) attachments.add(files);
			},
			onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
				const { nativeEvent } = event;
				if (event.key === "Escape") {
					if (onEscape === undefined || isImeKeyEvent(nativeEvent)) return;
					event.preventDefault();
					onEscape();
				} else if (isSubmitKey(nativeEvent, submitKey)) {
					event.preventDefault();
					void submit();
				}
			},
			readOnly: submitting,
		},
	};
}
