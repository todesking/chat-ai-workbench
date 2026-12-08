import { ArrowUp, Square } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import type { SubmitKey } from "../../lib/api-types.ts";
import {
	isSubmitKey,
	submitKeyDescription,
	submitKeyHint,
} from "../../lib/submit-key.ts";
import { Button } from "../ui/button.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { IconTooltip } from "./icon-tooltip.tsx";

export function Composer({
	submitKey,
	onSubmit,
	onStop,
	generating = false,
	stopping = false,
	disabled = false,
	autoFocus = false,
	initialText = "",
	toolbar,
}: {
	submitKey: SubmitKey;
	// Rejecting keeps the text so it can be sent again.
	onSubmit: (text: string) => Promise<unknown>;
	onStop?: () => void;
	generating?: boolean;
	stopping?: boolean;
	disabled?: boolean;
	// Focuses the text box on mount with the caret at the end.
	autoFocus?: boolean;
	initialText?: string;
	// Controls shown at the start of the bottom row.
	toolbar?: ReactNode;
}) {
	const [text, setText] = useState(initialText);
	const [submitting, setSubmitting] = useState(false);
	const textarea = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const element = textarea.current;
		if (!autoFocus || element === null) return;
		element.focus();
		element.setSelectionRange(element.value.length, element.value.length);
	}, [autoFocus]);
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
		if (event.key === "Escape") {
			if (
				generating &&
				onStop !== undefined &&
				!stopping &&
				!nativeEvent.isComposing &&
				nativeEvent.keyCode !== 229
			) {
				event.preventDefault();
				onStop();
			}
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
			className="@container flex flex-col gap-2 rounded-xl border border-input bg-background p-2 shadow-sm"
			onSubmit={(event) => {
				event.preventDefault();
				if (event.target !== event.currentTarget) return;
				void submit();
			}}
		>
			<Textarea
				ref={textarea}
				aria-label="Message"
				placeholder="Send a message"
				className="max-h-64 resize-none border-0 shadow-none focus-visible:ring-0"
				value={text}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={onKeyDown}
				disabled={disabled}
				readOnly={submitting}
			/>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center">{toolbar}</div>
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
								disabled={!canSubmit}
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
