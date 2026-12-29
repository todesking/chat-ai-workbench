import { cn } from "cn";
import { ArrowUp, Square } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import type { SubmitKey } from "../../../api/types.ts";
import { IconTooltip } from "../../../components/common/icon-tooltip.tsx";
import {
	toAnotherPage,
	useUnsavedChanges,
} from "../../../components/common/unsaved-changes.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { Textarea } from "../../../components/ui/textarea.tsx";
import type { MessageInput } from "../chat-api.ts";
import { AttachButton, PendingAttachmentList } from "./attachments.tsx";
import { submitKeyDescription, submitKeyHint } from "./submit-key.ts";
import {
	type ComposerInput,
	type ComposerInputOptions,
	useComposerInput,
} from "./use-composer-input.ts";
import { useMessageForm } from "./use-message-form.ts";

type ComposerFormProps = {
	submitKey: SubmitKey;
	// Rejecting keeps the text and the files so they can be sent again.
	onSubmit: (input: MessageInput) => Promise<unknown>;
	onStop?: () => void;
	generating?: boolean;
	stopping?: boolean;
	disabled?: boolean;
	// Called with the text box on mount, to focus it (`takeFocus` or
	// `takeFocusOnOpening`). The caret is put at the end if it did.
	autoFocus?: (textarea: HTMLElement) => boolean;
	// Controls shown at the start of the bottom row.
	toolbar?: ReactNode;
};

// Keeps its input by itself, or shows `input`, which then outlives it.
export type ComposerInputProps =
	| ({ input?: undefined } & Omit<ComposerInputOptions, "session">)
	| { input: ComposerInput };

export function Composer(props: ComposerFormProps & ComposerInputProps) {
	return props.input === undefined ? (
		<ComposerWithInput {...props} />
	) : (
		<ComposerForm {...props} />
	);
}

function ComposerWithInput({
	initialText,
	initialFiles,
	draftKey,
	...props
}: ComposerFormProps & Omit<ComposerInputOptions, "session">) {
	const input = useComposerInput({ initialText, initialFiles, draftKey });
	useUnsavedChanges({
		// The rest is kept in the draft.
		unsaved: input.attachments.uploading && !input.submitting,
		target: "the attachments being uploaded",
		isLostBy: toAnotherPage,
	});
	return <ComposerForm {...props} input={input} />;
}

function ComposerForm({
	input,
	submitKey,
	onSubmit,
	onStop,
	generating = false,
	stopping = false,
	disabled = false,
	autoFocus,
	toolbar,
}: ComposerFormProps & { input: ComposerInput }) {
	const { attachments, submitting } = input;
	const textarea = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const element = textarea.current;
		if (element === null || !autoFocus?.(element)) return;
		element.setSelectionRange(element.value.length, element.value.length);
	}, [autoFocus]);
	const form = useMessageForm({
		input,
		submitKey,
		disabled,
		blocked: generating,
		onSubmit,
		onEscape: generating && !stopping ? onStop : undefined,
	});

	return (
		<form
			className={cn(
				"@container flex flex-col gap-2 rounded-xl border border-input bg-background p-2 shadow-sm",
				form.dragging && "ring-2 ring-ring",
			)}
			{...form.formProps}
		>
			<PendingAttachmentList attachments={attachments} />
			<Textarea
				ref={textarea}
				aria-label="Message"
				placeholder="Send a message"
				className="max-h-64 resize-none border-0 shadow-none focus-visible:ring-0"
				disabled={disabled}
				{...form.textareaProps}
			/>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center">
					<AttachButton
						onAdd={attachments.add}
						disabled={disabled || submitting}
					/>
					{toolbar}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{/* Hidden in narrow composers to leave room for the settings. */}
					<p
						className="hidden px-1 text-xs text-muted-foreground @md:block"
						title={submitKeyDescription(submitKey)}
					>
						{submitKeyHint(submitKey)}
					</p>
					{generating ? (
						<IconTooltip label="Stop (Esc)">
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label="Stop"
								onClick={onStop}
								disabled={stopping || onStop === undefined}
							>
								<Square />
							</Button>
						</IconTooltip>
					) : (
						<IconTooltip label="Send">
							<Button
								type="submit"
								size="icon"
								aria-label="Send"
								disabled={!form.canSubmit}
							>
								<ArrowUp />
							</Button>
						</IconTooltip>
					)}
				</div>
			</div>
		</form>
	);
}
