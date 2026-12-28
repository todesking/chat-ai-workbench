import type { JsonObject } from "@caw/shared";
import { useState } from "react";
import { readDraft, updateDraft } from "./composer-draft.ts";

// The unsent changes to the generation settings of a composer, as a merge
// patch, and a function that replaces them. They are saved in the draft under
// `draftKey`, and read again whenever `shown`, what the composer is for,
// becomes something else.
export function useDraftSettings(
	draftKey: string | undefined,
	shown: string | null | undefined = draftKey,
) {
	const saved = () =>
		(draftKey === undefined ? undefined : readDraft(draftKey)?.settings) ?? {};
	const [patch, setPatch] = useState<JsonObject>(saved);
	const [loaded, setLoaded] = useState(shown);
	if (shown !== loaded) {
		setLoaded(shown);
		setPatch(saved());
	}
	const changePatch = (patch: JsonObject) => {
		setPatch(patch);
		if (draftKey !== undefined) updateDraft(draftKey, { settings: patch });
	};
	return [patch, changePatch] as const;
}
