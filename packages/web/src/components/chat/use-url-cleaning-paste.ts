import { type ClipboardEvent, useCallback } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { cleanUrlsInText } from "../../lib/url-cleaning.ts";

// Pastes text with the tracking parameters of its URLs removed, offering to
// undo. `setValue` must update the controlled textarea (and its draft).
export function useUrlCleaningPaste(setValue: (value: string) => void) {
	return useCallback(
		(event: ClipboardEvent<HTMLTextAreaElement>) => {
			const pasted = event.clipboardData.getData("text/plain");
			if (pasted === "") return;
			const { text: cleaned, changed } = cleanUrlsInText(pasted);
			if (!changed) return;
			event.preventDefault();

			const textarea = event.currentTarget;
			const start = textarea.selectionStart;
			const end = textarea.selectionEnd;
			const value = textarea.value;
			const inserted =
				typeof document.execCommand === "function" &&
				document.execCommand("insertText", false, cleaned);
			if (!inserted) {
				flushSync(() =>
					setValue(value.slice(0, start) + cleaned + value.slice(end)),
				);
				textarea.setSelectionRange(
					start + cleaned.length,
					start + cleaned.length,
				);
			}

			toast("Removed tracking parameters from the URL", {
				action: {
					label: "Undo",
					onClick: () => {
						const current = textarea.value;
						if (current.slice(start, start + cleaned.length) !== cleaned)
							return;
						setValue(
							current.slice(0, start) +
								pasted +
								current.slice(start + cleaned.length),
						);
					},
				},
			});
		},
		[setValue],
	);
}
