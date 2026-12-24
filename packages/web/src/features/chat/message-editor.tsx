import type { FilePart } from "@caw/shared";
import { cn } from "cn";
import type { SubmitKey } from "../../api/types.ts";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import type { MessageInput } from "./chat-api.ts";
import {
	AttachButton,
	PendingAttachmentList,
} from "./composer/attachments.tsx";
import { useComposerInput } from "./composer/use-composer-input.ts";
import { useMessageForm } from "./composer/use-message-form.ts";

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
	// Must have closed the editor when it resolves, as the input is emptied
	// then. Rejecting keeps the editor open with the text.
	onSubmit: (input: MessageInput) => Promise<unknown>;
	onCancel: () => void;
	// Whether sending is disabled. The message can still be edited.
	disabled?: boolean;
}) {
	const input = useComposerInput({ initialText, initialFiles });
	const { attachments, submitting } = input;
	const form = useMessageForm({
		input,
		submitKey,
		blocked: disabled,
		onSubmit,
		onEscape: onCancel,
	});

	return (
		<form
			className={cn(
				"flex w-full flex-col gap-2 rounded-lg border border-input bg-background p-2",
				form.dragging && "ring-2 ring-ring",
			)}
			{...form.formProps}
		>
			<PendingAttachmentList attachments={attachments} />
			<Textarea
				aria-label="Edit message"
				className="max-h-96 resize-none border-0 shadow-none focus-visible:ring-0"
				{...form.textareaProps}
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
				<Button type="submit" disabled={!form.canSubmit}>
					Send
				</Button>
			</div>
		</form>
	);
}
