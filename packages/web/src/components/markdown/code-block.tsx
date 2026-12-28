import { cn } from "cn";
import type { Element, Root } from "hast";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { CheckIcon, CopyIcon, MessagesSquare } from "lucide-react";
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
import { writeClipboardText } from "../../lib/clipboard.ts";
import { errorToast } from "../../lib/error-toast.ts";
import { Button } from "../ui/button.tsx";
import {
	highlightToHast,
	loadHighlighter,
	resolveLanguage,
} from "./highlighter.ts";
import { MARK_ID_ATTRIBUTE } from "./source-marks.ts";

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

export type BlockMark = { id: string; label: string };

// The element around a code block that carries its source range and, when
// the block is in a mark, opens the mark when clicked.
export function CodeBlockFrame({
	mark,
	attributes,
	children,
}: {
	mark: BlockMark | undefined;
	attributes: Record<`data-source-${string}`, string>;
	children: ReactNode;
}) {
	return (
		<div
			className={cn(
				"my-3",
				mark !== undefined &&
					"cursor-pointer rounded-md ring-2 ring-highlight hover:ring-highlight-strong",
			)}
			{...attributes}
			{...(mark === undefined ? {} : { [MARK_ID_ATTRIBUTE]: mark.id })}
		>
			{children}
		</div>
	);
}

const COPIED_FEEDBACK_MS = 2000;

function CopyButton({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
		return () => clearTimeout(timer);
	}, [copied]);

	const copy = async () => {
		try {
			await writeClipboardText(text);
			setCopied(true);
		} catch (error) {
			errorToast(
				"Could not copy the code",
				error instanceof Error ? error.message : undefined,
			);
		}
	};

	return (
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label={copied ? "Copied" : "Copy code"}
			onClick={copy}
		>
			{copied ? <CheckIcon /> : <CopyIcon />}
		</Button>
	);
}

export const CodeBlock = memo(function CodeBlock({
	code,
	language,
	markId,
	markLabel,
	actions,
	notice,
	body,
}: {
	code: string;
	language: string | undefined;
	// A mark the block is in (see `rehypeSourceMarks`): a button opens it.
	markId?: string;
	markLabel?: string;
	// Controls shown in the header before the mark and copy buttons.
	actions?: ReactNode;
	// Shown between the header and the code.
	notice?: ReactNode;
	// Shown instead of the code (a drawn diagram).
	body?: ReactNode;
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
			<div className="flex items-center justify-between border-b py-0.5 pr-1 pl-3 text-xs text-muted-foreground">
				<span>{language ?? "text"}</span>
				<div className="flex items-center">
					{actions}
					{markId !== undefined && (
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={markLabel}
							title={markLabel}
							{...{ [MARK_ID_ATTRIBUTE]: markId }}
						>
							<MessagesSquare />
						</Button>
					)}
					<CopyButton text={code} />
				</div>
			</div>
			{notice}
			{body ?? (
				<pre className="shiki overflow-x-auto p-3 font-mono text-sm leading-relaxed">
					<code data-language={lang}>{highlighted ?? code}</code>
				</pre>
			)}
		</div>
	);
});
