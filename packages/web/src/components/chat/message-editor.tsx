import { type KeyboardEvent, useState } from "react";
import type { SubmitKey } from "../../lib/api-types.ts";
import { isSubmitKey } from "../../lib/submit-key.ts";
import { Button } from "../ui/button.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { useUrlCleaningPaste } from "./use-url-cleaning-paste.ts";

export function MessageEditor({
	initialText,
	submitKey,
	onSubmit,
	onCancel,
	disabled = false,
}: {
	initialText: string;
	submitKey: SubmitKey;
	// Rejecting keeps the editor open with the text.
	onSubmit: (text: string) => Promise<unknown>;
	onCancel: () => void;
	disabled?: boolean;
}) {
	const [text, setText] = useState(initialText);
	const [submitting, setSubmitting] = useState(false);
	const onPaste = useUrlCleaningPaste(setText);
	const canSubmit = text.trim() !== "" && !submitting && !disabled;

	const submit = async () => {
		if (!canSubmit) return;
		setSubmitting(true);
		try {
			await onSubmit(text.trim());
		} catch {
			// The mutation shows the error.
		} finally {
			setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		const { nativeEvent } = event;
		if (
			event.key === "Escape" &&
			!nativeEvent.isComposing &&
			nativeEvent.keyCode !== 229
		) {
			event.preventDefault();
			onCancel();
			return;
		}
		if (
			isSubmitKey(
				{
					key: event.key,
					metaKey: event.metaKey,
					ctrlKey: event.ctrlKey,
					shiftKey: event.shiftKey,
					altKey: event.altKey,
					isComposing: nativeEvent.isComposing,
					keyCode: nativeEvent.keyCode,
				},
				submitKey,
			)
		) {
			event.preventDefault();
			void submit();
		}
	};

	return (
		<form
			className="flex w-full flex-col gap-2 rounded-lg border border-input bg-background p-2"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<Textarea
				aria-label="Edit message"
				className="max-h-96 resize-none border-0 shadow-none focus-visible:ring-0"
				value={text}
				onChange={(event) => setText(event.target.value)}
				onPaste={onPaste}
				onKeyDown={onKeyDown}
				readOnly={submitting}
				autoFocus
			/>
			<div className="flex justify-end gap-2">
				<Button type="button" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={!canSubmit}>
					Send
				</Button>
			</div>
		</form>
	);
}
