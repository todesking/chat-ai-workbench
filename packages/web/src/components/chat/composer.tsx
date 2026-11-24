import { ArrowUp, Square } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import type { SubmitKey } from "../../lib/api-types.ts";
import { isSubmitKey, submitKeyHint } from "../../lib/submit-key.ts";
import { Button } from "../ui/button.tsx";
import { Textarea } from "../ui/textarea.tsx";

export function Composer({
	submitKey,
	onSubmit,
	onStop,
	generating = false,
	stopping = false,
	disabled = false,
	autoFocus = false,
}: {
	submitKey: SubmitKey;
	// Rejecting keeps the text so it can be sent again.
	onSubmit: (text: string) => Promise<unknown>;
	onStop?: () => void;
	generating?: boolean;
	stopping?: boolean;
	disabled?: boolean;
	autoFocus?: boolean;
}) {
	const [text, setText] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const canSubmit =
		text.trim() !== "" && !submitting && !generating && !disabled;

	const submit = async () => {
		if (!canSubmit) return;
		setSubmitting(true);
		try {
			await onSubmit(text.trim());
			setText("");
		} catch {
			// The mutation shows the error.
		} finally {
			setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		const { nativeEvent } = event;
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
			className="flex flex-col gap-2 rounded-xl border border-input bg-background p-2 shadow-sm"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<Textarea
				aria-label="Message"
				placeholder="Send a message"
				className="max-h-64 resize-none border-0 shadow-none focus-visible:ring-0"
				value={text}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={onKeyDown}
				disabled={disabled}
				readOnly={submitting}
				autoFocus={autoFocus}
			/>
			<div className="flex items-center justify-between gap-2">
				<p className="px-1 text-xs text-muted-foreground">
					{submitKeyHint(submitKey)}
				</p>
				{generating ? (
					<Button
						type="button"
						variant="secondary"
						onClick={onStop}
						disabled={stopping || onStop === undefined}
					>
						<Square />
						Stop
					</Button>
				) : (
					<Button type="submit" disabled={!canSubmit}>
						<ArrowUp />
						Send
					</Button>
				)}
			</div>
		</form>
	);
}
