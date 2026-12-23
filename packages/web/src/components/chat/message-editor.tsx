import type { FilePart } from "@caw/core/shared";
import { cn } from "cn";
import { type ClipboardEvent, type KeyboardEvent, useState } from "react";
import type { SubmitKey } from "../../lib/api-types.ts";
import type { MessageInput } from "../../lib/chat-api.ts";
import { isImeKeyEvent } from "../../lib/ime.ts";
import { isSubmitKey } from "../../lib/submit-key.ts";
import { Button } from "../ui/button.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { AttachButton, PendingAttachmentList } from "./attachments.tsx";
import { pastedFiles, useAttachments, useFileDrop } from "./use-attachments.ts";
import { useUrlCleaningPaste } from "./use-url-cleaning-paste.ts";

export function MessageEditor({
	initialText,
	initialFiles,
	submitKey,
	onSubmit,
	onCancel,
	disabled = false,
}: {
	initialText: string;
	// The original message's attachments, which can be removed or added to.
	initialFiles?: readonly FilePart[];
	submitKey: SubmitKey;
	// Rejecting keeps the editor open with the text.
	onSubmit: (input: MessageInput) => Promise<unknown>;
	onCancel: () => void;
	disabled?: boolean;
}) {
	const [text, setText] = useState(initialText);
	const [submitting, setSubmitting] = useState(false);
	const attachments = useAttachments(initialFiles);
	const onUrlPaste = useUrlCleaningPaste(setText);
	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = pastedFiles(event);
		if (files.length === 0) {
			onUrlPaste(event);
			return;
		}
		event.preventDefault();
		if (!submitting) attachments.add(files);
	};
	const drop = useFileDrop(attachments.add, submitting);
	const canSubmit =
		(text.trim() !== "" || attachments.parts.length > 0) &&
		!attachments.uploading &&
		!submitting &&
		!disabled;

	const submit = async () => {
		if (!canSubmit) return;
		setSubmitting(true);
		try {
			await onSubmit({ text: text.trim(), files: attachments.parts });
		} catch {
			// The mutation shows the error.
		} finally {
			setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		const { nativeEvent } = event;
		if (event.key === "Escape" && !isImeKeyEvent(nativeEvent)) {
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
			className={cn(
				"flex w-full flex-col gap-2 rounded-lg border border-input bg-background p-2",
				drop.dragging && "ring-2 ring-ring",
			)}
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
			{...drop.handlers}
		>
			<PendingAttachmentList attachments={attachments} />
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
			<div className="flex items-center gap-2">
				<AttachButton onAdd={attachments.add} disabled={submitting} />
				<Button
					type="button"
					variant="ghost"
					className="ml-auto"
					onClick={onCancel}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={!canSubmit}>
					Send
				</Button>
			</div>
		</form>
	);
}
