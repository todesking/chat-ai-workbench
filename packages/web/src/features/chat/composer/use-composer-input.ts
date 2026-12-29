import type { FilePart } from "@caw/shared";
import { useLayoutEffect, useRef, useState } from "react";
import type { MessageInput } from "../chat-api.ts";
import { readDraft, removeDraft, updateDraft } from "./composer-draft.ts";
import { isUnchanged, readyParts, useAttachments } from "./use-attachments.ts";

export type ComposerInputOptions = {
	// Used when there is no saved draft.
	initialText?: string;
	// The files attached when there is no saved draft.
	initialFiles?: readonly FilePart[];
	// Saves the unsent text and the uploaded files under this key and restores
	// them on mount. Changing it shows the draft of the other key instead.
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
	const readSaved = () =>
		draftKey === undefined ? undefined : readDraft(draftKey);
	const [first] = useState(readSaved);
	const [text, setText] = useState(first?.text ?? initialText);
	const attachments = useAttachments(
		first?.files ?? initialFiles,
		first !== undefined,
	);
	const [submitting, setSubmitting] = useState(false);
	const [loaded, setLoaded] = useState({ draftKey, session });
	if (session !== loaded.session || draftKey !== loaded.draftKey) {
		setLoaded({ draftKey, session });
		const saved = readSaved();
		setText(saved?.text ?? initialText);
		attachments.reset(saved?.files ?? initialFiles, saved !== undefined);
		if (session !== loaded.session) setSubmitting(false);
	}
	const shown = useRef({ draftKey, session });
	useLayoutEffect(() => {
		shown.current = { draftKey, session };
	}, [draftKey, session]);
	const { items } = attachments;
	useLayoutEffect(() => {
		if (draftKey === undefined) return;
		updateDraft(draftKey, { files: readyParts(items) });
	}, [draftKey, items]);

	return {
		text,
		changeText: (value: string) => {
			setText(value);
			if (draftKey !== undefined) updateDraft(draftKey, { text: value });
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
				if (draftKey !== undefined) removeDraft(draftKey);
				// Another input is shown by now.
				if (
					shown.current.session !== session ||
					shown.current.draftKey !== draftKey
				) {
					return;
				}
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
