import { cn } from "cn";
import { useLayoutEffect, useRef } from "react";
import type { SubmitKey } from "../../api/types.ts";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import type { MessageInput } from "./chat-api.ts";
import {
	AttachButton,
	PendingAttachmentList,
} from "./composer/attachments.tsx";
import { takeFocus } from "./composer/take-focus.ts";
import type { ComposerInput } from "./composer/use-composer-input.ts";
import { useMessageForm } from "./composer/use-message-form.ts";

export function MessageEditor({
	input,
	submitKey,
	onSubmit,
	onCancel,
	disabled = false,
}: {
	// Starts with the original message's text and attachments.
	input: ComposerInput;
	submitKey: SubmitKey;
	// Must have closed the editor when it resolves, as the input is emptied
	// then. Rejecting keeps the editor open with the text.
	onSubmit: (input: MessageInput) => Promise<unknown>;
	onCancel: () => void;
	// Whether sending is disabled. The message can still be edited.
	disabled?: boolean;
}) {
	const { attachments, submitting } = input;
	const textarea = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		if (textarea.current !== null) takeFocus(textarea.current);
	}, []);
	const cancel = () => {
		// Gets the focus back, instead of the button, when the user is asked
		// about the changes and goes on editing.
		textarea.current?.focus({ preventScroll: true });
		onCancel();
	};
	const form = useMessageForm({
		input,
		submitKey,
		blocked: disabled,
		onSubmit,
		onEscape: cancel,
	});

	return (
		<form
			className={cn(
				"flex w-full scroll-clear-of-bars flex-col gap-2 rounded-lg border border-input bg-background p-2",
				form.dragging && "ring-2 ring-ring",
			)}
			{...form.formProps}
		>
			<PendingAttachmentList attachments={attachments} />
			<Textarea
				aria-label="Edit message"
				className="max-h-96 resize-none border-0 shadow-none focus-visible:ring-0"
				{...form.textareaProps}
				ref={textarea}
			/>
			<div className="flex items-center gap-2">
				<AttachButton onAdd={attachments.add} disabled={submitting} />
				<Button
					type="button"
					variant="ghost"
					className="ml-auto"
					onClick={cancel}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={!form.canSubmit}>
					Send
				</Button>
			</div>
		</form>
	);
}
