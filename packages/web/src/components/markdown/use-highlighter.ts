import { useEffect, useState } from "react";
import type { HighlighterCore } from "shiki/core";
import { loadHighlighter } from "./highlighter.ts";

// Undefined until `lang` (a name returned by resolveLanguage) can be
// highlighted, which it never is when loading fails.
export function useHighlighter(
	lang: string | undefined,
): HighlighterCore | undefined {
	const [state, setState] = useState<{
		lang: string;
		instance: HighlighterCore;
	}>();
	useEffect(() => {
		if (lang === undefined) return;
		let cancelled = false;
		loadHighlighter(lang).then(
			(instance) => {
				if (!cancelled) setState({ lang, instance });
			},
			() => {},
		);
		return () => {
			cancelled = true;
		};
	}, [lang]);
	return state !== undefined && state.lang === lang
		? state.instance
		: undefined;
}
