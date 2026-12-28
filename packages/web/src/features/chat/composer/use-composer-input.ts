import type { FilePart } from "@caw/shared";
import { useLayoutEffect, useRef, useState } from "react";
import type { MessageInput } from "../chat-api.ts";
import { readDraft, writeDraft } from "./composer-draft.ts";
import { isUnchanged, useAttachments } from "./use-attachments.ts";

export type ComposerInputOptions = {
	// Used when there is no saved draft.
	initialText?: string;
	// The files attached at first. Attachments are not saved in drafts.
	initialFiles?: readonly FilePart[];
	// Saves the unsent text under this key and restores it on mount. Changing
	// it to another key shows that key's draft instead; setting it where
	// there was none keeps the text, which is saved from the next change.
	draftKey?: string;
	// Changing it (to another number or object) starts over as on mount: what
	// was typed and attached is dropped, and a message still being sent no
	// longer affects the input. It does what a `key` does where that would also
	// remount what must stay.
	session?: number | object | null;
};

// The unsent message of a composer or a message editor: its text and files,
// and whether it is being sent. `Composer` keeps it by itself unless it is given one, kept by a
// component that outlives the composer.
export function useComposerInput({
	initialText = "",
	initialFiles,
	draftKey,
	session,
}: ComposerInputOptions = {}) {
	const startText = () =>
		(draftKey === undefined ? undefined : readDraft(draftKey)) ?? initialText;
	const [text, setText] = useState(startText);
	const attachments = useAttachments(initialFiles);
	const [submitting, setSubmitting] = useState(false);
	const [loaded, setLoaded] = useState({ draftKey, session });
	if (session !== loaded.session) {
		setLoaded({ draftKey, session });
		setText(startText());
		attachments.reset(initialFiles);
		setSubmitting(false);
	} else if (draftKey !== loaded.draftKey) {
		setLoaded({ draftKey, session });
		if (draftKey !== undefined && loaded.draftKey !== undefined) {
			setText(readDraft(draftKey) ?? "");
			attachments.reset();
		}
	}
	const shown = useRef({ draftKey, session });
	useLayoutEffect(() => {
		shown.current = { draftKey, session };
	}, [draftKey, session]);

	return {
		text,
		changeText: (value: string) => {
			setText(value);
			if (draftKey !== undefined) writeDraft(draftKey, value);
		},
		attachments,
		// Whether it differs from `initialText` and `initialFiles`.
		changed:
			text !== initialText ||
			!isUnchanged(attachments.items, initialFiles ?? []),
		submitting,
		// Empties the input once `send` has succeeded.
		submit: async (send: (input: MessageInput) => Promise<unknown>) => {
			setSubmitting(true);
			try {
				await send({ text: text.trim(), files: attachments.parts });
				// Also when the composer was unmounted by the send, as on the home
				// page.
				if (draftKey !== undefined) writeDraft(draftKey, "");
				// Another input is shown by now.
				if (shown.current.session !== session) return;
				if (draftKey !== undefined && shown.current.draftKey !== draftKey)
					return;
				setText("");
				attachments.reset();
			} catch {
				// The mutation shows the error.
			} finally {
				if (shown.current.session === session) setSubmitting(false);
			}
		},
	};
}

export type ComposerInput = ReturnType<typeof useComposerInput>;
