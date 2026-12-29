import { type ComponentProps, memo, useEffect, useState } from "react";
import type { HighlighterCore } from "shiki/core";
import { normalizeLineBreaks } from "../../lib/line-breaks.ts";
import { LayeredTextarea } from "../ui/layered-textarea.tsx";
import { type HighlightedLine, highlightLines } from "./highlighted-lines.ts";
import { useHighlighter } from "./use-highlighter.ts";

// How long highlighting may hold up the page at a time.
const SLICE_MS = 5;

const NOTHING: { value: string; lines: HighlightedLine[]; finished: boolean } =
	{ value: "", lines: [], finished: true };

// The current text, always whole: what does not get its colors at once gets
// them in the next slices.
function useHighlightedLines(
	instance: HighlighterCore | undefined,
	value: string,
): readonly HighlightedLine[] {
	const [highlighted, setHighlighted] = useState(NOTHING);
	const highlight = (
		instance: HighlighterCore,
		previous: readonly HighlightedLine[],
	) => ({
		value,
		...highlightLines(
			instance,
			previous,
			normalizeLineBreaks(value),
			performance.now() + SLICE_MS,
		),
	});
	let current = highlighted;
	if (instance !== undefined && highlighted.value !== value) {
		current = highlight(instance, highlighted.lines);
		setHighlighted(current);
	}
	useEffect(() => {
		if (instance === undefined || current.finished) return;
		const timer = setTimeout(() =>
			setHighlighted(highlight(instance, current.lines)),
		);
		return () => clearTimeout(timer);
	});
	return current.lines;
}

const Line = memo(function Line({ line }: { line: HighlightedLine }) {
	return (
		<div>
			{line.text === "" ? (
				<br />
			) : (
				line.tokens.map(({ text, color }, index) =>
					color === undefined ? (
						text
					) : (
						// biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity
						<span key={index} style={{ color }}>
							{text}
						</span>
					),
				)
			)}
		</div>
	);
});

// A textarea that colors its text as Markdown, once the highlighter has loaded.
export function MarkdownTextarea({
	value,
	...props
}: Omit<ComponentProps<typeof LayeredTextarea>, "layer" | "value"> & {
	value: string;
}) {
	const instance = useHighlighter("markdown");
	const lines = useHighlightedLines(instance, value);
	return (
		<LayeredTextarea
			{...props}
			value={value}
			layer={
				instance === undefined || value === ""
					? undefined
					: lines.map((line) => <Line key={line.id} line={line} />)
			}
		/>
	);
}
