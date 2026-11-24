import type { Element, Root } from "hast";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import {
	memo,
	type ReactNode,
	useDeferredValue,
	useEffect,
	useMemo,
	useState,
} from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { HighlighterCore } from "shiki/core";
import {
	highlightToHast,
	loadHighlighter,
	resolveLanguage,
} from "./highlighter.ts";

function useHighlighter(lang: string | undefined): HighlighterCore | undefined {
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

// Renders the <code> element of Shiki's <pre> so the surrounding markup stays ours.
function renderHighlighted(root: Root): ReactNode {
	const pre = root.children[0];
	const code =
		pre?.type === "element"
			? pre.children.find(
					(child): child is Element =>
						child.type === "element" && child.tagName === "code",
				)
			: undefined;
	if (code === undefined) return null;
	return toJsxRuntime(
		{ type: "root", children: code.children },
		{
			Fragment,
			jsx,
			jsxs,
		},
	);
}

export const CodeBlock = memo(function CodeBlock({
	code,
	language,
}: {
	code: string;
	language: string | undefined;
}) {
	const lang = resolveLanguage(language);
	const instance = useHighlighter(lang);
	const deferredCode = useDeferredValue(code);
	const highlighted = useMemo(
		() =>
			instance !== undefined && lang !== undefined
				? renderHighlighted(highlightToHast(instance, deferredCode, lang))
				: null,
		[instance, deferredCode, lang],
	);

	return (
		<div className="overflow-hidden rounded-md border bg-code-background">
			<div className="flex items-center justify-between border-b px-3 py-1 text-xs text-muted-foreground">
				<span>{language ?? "text"}</span>
			</div>
			<pre className="shiki overflow-x-auto p-3 font-mono text-sm leading-relaxed">
				<code data-language={lang}>{highlighted ?? code}</code>
			</pre>
		</div>
	);
});
