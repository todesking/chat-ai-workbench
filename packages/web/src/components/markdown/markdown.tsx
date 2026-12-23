import "katex/dist/katex.min.css";
import { openCitationMarkerStart } from "@caw/core/shared";
import { cn } from "cn";
import type { Element, ElementContent } from "hast";
import {
	createContext,
	memo,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { SourceMap } from "../../lib/citations.ts";
import { CitationChip } from "./citation-chip.tsx";
import { remarkCitations } from "./citations.ts";
import { CodeBlock, CodeBlockFrame } from "./code-block.tsx";
import { rehypeCodeFences } from "./code-fences.ts";
import { remarkHtmlTags } from "./html-tags.ts";
import { rehypeImagesAsLinks } from "./image-links.ts";
import {
	applyEdits,
	editsInRange,
	type MathDelimiterEdit,
	mathDelimiterEdits,
} from "./math-delimiters.ts";
import { MermaidBlock } from "./mermaid-block.tsx";
import { listenToTripleClicks } from "./paragraph-selection.ts";
import {
	listenToMarks,
	rehypeSourceMarks,
	type SourceMark,
} from "./source-marks.ts";
import {
	registerSourceRoot,
	rehypeSourcePositions,
	SOURCE_ROOT_ATTRIBUTE,
	sourceAttributes,
} from "./source-positions.ts";

// Shared by the renderer and splitBlocks. The CJK plugins must come after
// remark-gfm. A single `$` is not math so that amounts of money stay text.
// Raw HTML is shown as text, except for the few tags of `remarkHtmlTags`.
// Citation markers become `cite` elements (see `remarkCitations`).
const REMARK_PLUGINS = [
	remarkGfm,
	remarkCjkFriendly,
	remarkCjkFriendlyGfmStrikethrough,
	[remarkMath, { singleDollarTextMath: false }],
	remarkHtmlTags,
	remarkCitations,
] satisfies Options["remarkPlugins"];

// rehype-katex replaces the `pre` / `code` elements that hold math, so the
// code components below never see math. Images are never loaded: they become
// links (see `rehypeImagesAsLinks`).
const REHYPE_PLUGINS = [
	[rehypeKatex, { errorColor: "var(--destructive)" }],
	rehypeImagesAsLinks,
] satisfies Options["rehypePlugins"];

function textContent(node: ElementContent): string {
	if (node.type === "text") return node.value;
	if (node.type === "element") return node.children.map(textContent).join("");
	return "";
}

function stringProperty(
	element: Element | undefined,
	name: string,
): string | undefined {
	const value = element?.properties[name];
	return typeof value === "string" ? value : undefined;
}

function codeOf(pre: Element | undefined): { code: string; language?: string } {
	const code = pre?.children.find(
		(child): child is Element =>
			child.type === "element" && child.tagName === "code",
	);
	if (code === undefined) return { code: "" };
	const className = code.properties.className;
	const languageClass = Array.isArray(className)
		? className.find(
				(name): name is string =>
					typeof name === "string" && name.startsWith("language-"),
			)
		: undefined;
	return {
		code: textContent(code).replace(/\n$/, ""),
		language: languageClass?.slice("language-".length),
	};
}

const NO_SOURCES: SourceMap = new Map();

// What the code blocks and citations of a `Markdown` need to know about it.
const MarkdownContext = createContext<{
	streaming: boolean;
	diagrams: boolean;
	sources: SourceMap;
}>({ streaming: false, diagrams: true, sources: NO_SOURCES });

// The `cite` elements of `remarkCitations`.
function Citation({ node }: { node: Element | undefined }) {
	const { sources } = useContext(MarkdownContext);
	const ids = stringProperty(node, "dataSourceIds") ?? "";
	return (
		<CitationChip
			sourceIds={ids.split(" ").filter((id) => id !== "")}
			locator={stringProperty(node, "dataLocator")}
			sources={sources}
			attributes={sourceAttributes(node)}
		/>
	);
}

function PreBlock({ node }: { node: Element | undefined }) {
	const { streaming, diagrams } = useContext(MarkdownContext);
	const { code, language } = codeOf(node);
	// Set by `rehypeSourceMarks` on code blocks in a mark.
	const markId = stringProperty(node, "dataMarkId");
	const markLabel = stringProperty(node, "dataMarkLabel");
	const mark =
		markId === undefined || markLabel === undefined
			? undefined
			: { id: markId, label: markLabel };
	const attributes = sourceAttributes(node);
	if (diagrams && language === "mermaid") {
		return (
			<MermaidBlock
				code={code}
				// Set by `rehypeCodeFences`.
				pending={streaming && node?.properties.dataFenceOpen === true}
				mark={mark}
				attributes={attributes}
			/>
		);
	}
	return (
		<CodeBlockFrame mark={mark} attributes={attributes}>
			<CodeBlock
				code={code}
				language={language}
				markId={mark?.id}
				markLabel={mark?.label}
			/>
		</CodeBlockFrame>
	);
}

const COMPONENTS: Components = {
	h1: ({ node: _, className, ...props }) => (
		<h1
			className={cn("mt-6 mb-3 text-2xl font-semibold first:mt-0", className)}
			{...props}
		/>
	),
	h2: ({ node: _, className, ...props }) => (
		<h2
			className={cn("mt-6 mb-3 text-xl font-semibold first:mt-0", className)}
			{...props}
		/>
	),
	h3: ({ node: _, className, ...props }) => (
		<h3
			className={cn("mt-5 mb-2 text-lg font-semibold first:mt-0", className)}
			{...props}
		/>
	),
	h4: ({ node: _, className, ...props }) => (
		<h4
			className={cn("mt-4 mb-2 text-base font-semibold first:mt-0", className)}
			{...props}
		/>
	),
	h5: ({ node: _, className, ...props }) => (
		<h5
			className={cn("mt-4 mb-2 text-sm font-semibold first:mt-0", className)}
			{...props}
		/>
	),
	h6: ({ node: _, className, ...props }) => (
		<h6
			className={cn(
				"mt-4 mb-2 text-sm font-semibold text-muted-foreground first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	p: ({ node: _, className, ...props }) => (
		<p
			className={cn("my-3 leading-relaxed first:mt-0 last:mb-0", className)}
			{...props}
		/>
	),
	a: ({ node: _, className, ...props }) => (
		<a
			className={cn(
				"text-primary underline underline-offset-4 hover:text-primary/80",
				className,
			)}
			target="_blank"
			rel="noopener noreferrer"
			{...props}
		/>
	),
	ul: ({ node: _, className, ...props }) => (
		<ul className={cn("my-3 list-disc pl-6", className)} {...props} />
	),
	ol: ({ node: _, className, ...props }) => (
		<ol className={cn("my-3 list-decimal pl-6", className)} {...props} />
	),
	li: ({ node: _, className, ...props }) => (
		<li className={cn("my-1 leading-relaxed", className)} {...props} />
	),
	blockquote: ({ node: _, className, ...props }) => (
		<blockquote
			className={cn("my-3 border-l-4 pl-4 text-muted-foreground", className)}
			{...props}
		/>
	),
	hr: ({ node: _, className, ...props }) => (
		<hr className={cn("my-6", className)} {...props} />
	),
	table: ({ node: _, className, ...props }) => (
		<div className="my-3 overflow-x-auto">
			<table
				className={cn("w-full border-collapse text-sm", className)}
				{...props}
			/>
		</div>
	),
	th: ({ node: _, className, ...props }) => (
		<th
			className={cn(
				"border bg-muted px-3 py-1.5 text-left font-semibold",
				className,
			)}
			{...props}
		/>
	),
	td: ({ node: _, className, ...props }) => (
		<td className={cn("border px-3 py-1.5", className)} {...props} />
	),
	code: ({ node: _, className, ...props }) => (
		<code
			className={cn(
				"rounded-sm bg-code-background px-1 py-0.5 font-mono text-sm",
				className,
			)}
			{...props}
		/>
	),
	pre: ({ node }) => <PreBlock node={node} />,
	cite: ({ node }) => <Citation node={node} />,
};

type MarkdownBlockProps = {
	source: string;
	// The block's offset in the whole source and the edits that rewrote it
	// (see `Block`), when rendering with positions.
	offset: number | undefined;
	edits: readonly MathDelimiterEdit[];
	marks: readonly SourceMark[];
};

function sameEdits(
	a: readonly MathDelimiterEdit[],
	b: readonly MathDelimiterEdit[],
): boolean {
	return (
		a.length === b.length &&
		a.every((edit, index) => {
			const other = b[index];
			return (
				other !== undefined &&
				edit.start === other.start &&
				edit.end === other.end &&
				edit.text === other.text
			);
		})
	);
}

function sameMarks(
	a: readonly SourceMark[],
	b: readonly SourceMark[],
): boolean {
	return (
		a.length === b.length &&
		a.every((mark, index) => {
			const other = b[index];
			return (
				other !== undefined &&
				mark.start === other.start &&
				mark.end === other.end &&
				mark.id === other.id &&
				mark.label === other.label
			);
		})
	);
}

const NO_MARKS: readonly SourceMark[] = [];

const MarkdownBlock = memo(
	function MarkdownBlock({ source, offset, edits, marks }: MarkdownBlockProps) {
		const rehypePlugins = useMemo(
			(): Options["rehypePlugins"] =>
				offset === undefined
					? [[rehypeCodeFences, { source }], ...REHYPE_PLUGINS]
					: [
							[rehypeCodeFences, { source }],
							[rehypeSourcePositions, { source, offset, edits }],
							[rehypeSourceMarks, { marks, offset }],
							...REHYPE_PLUGINS,
						],
			[source, offset, edits, marks],
		);
		return (
			<ReactMarkdown
				remarkPlugins={REMARK_PLUGINS}
				rehypePlugins={rehypePlugins}
				components={COMPONENTS}
			>
				{source}
			</ReactMarkdown>
		);
	},
	// The edits are a new array on every split; compare them by value so that
	// finished blocks do not re-render while a message streams in.
	(previous, next) =>
		previous.source === next.source &&
		previous.offset === next.offset &&
		sameEdits(previous.edits, next.edits) &&
		sameMarks(previous.marks, next.marks),
);

const parser = unified().use(remarkParse).use(REMARK_PLUGINS);

// A top-level block: `source` is its Markdown after `normalizeMathDelimiters`,
// `offset` its start in the source before, and `edits` the rewrites that turn
// the source from `offset` into `source` (relative to `offset`).
type Block = { source: string; offset: number; edits: MathDelimiterEdit[] };

// Splits the source into top-level blocks so that, while a message streams in,
// only the last block re-renders. Definitions can be referenced from any block,
// so documents containing them are rendered as a whole.
export function splitBlockRanges(
	source: string,
	{ mathDelimiters = true }: { mathDelimiters?: boolean } = {},
): Block[] {
	const edits = mathDelimiters ? mathDelimiterEdits(source) : [];
	const normalized = applyEdits(source, edits);
	const whole = [{ source: normalized, offset: 0, edits }];
	const tree = parser.parse(normalized);
	const blocks: Block[] = [];
	for (const node of tree.children) {
		if (node.type === "definition" || node.type === "footnoteDefinition") {
			return whole;
		}
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) return whole;
		const range = editsInRange(edits, start, end);
		blocks.push({
			source: normalized.slice(start, end),
			offset: range.start,
			edits: range.edits,
		});
	}
	return blocks;
}

export function splitBlocks(source: string): string[] {
	return splitBlockRanges(source).map((block) => block.source);
}

export function Markdown({
	source,
	className,
	sourcePositions = false,
	marks = NO_MARKS,
	onOpenMark,
	diagrams = true,
	mathDelimiters = true,
	streaming = false,
	sources = NO_SOURCES,
}: {
	source: string;
	className?: string;
	// Ties the rendered elements to their range of the source (as given, before
	// `normalizeMathDelimiters`) so that selections can be quoted as Markdown
	// (see `quoteOfRange`).
	sourcePositions?: boolean;
	// Ranges of the source to highlight, with `sourcePositions` only (see
	// `rehypeSourceMarks`); later marks win where they overlap. Clicking one
	// calls `onOpenMark` with its id.
	marks?: readonly SourceMark[];
	onOpenMark?: (id: string) => void;
	// When false, Mermaid code blocks are shown as code instead of being drawn.
	diagrams?: boolean;
	// When false, `\(...\)` and `\[...\]` are escaped brackets as in standard
	// Markdown rather than math.
	mathDelimiters?: boolean;
	// While the source is being generated, Mermaid code blocks are drawn only
	// once their closing fence has arrived, and a citation marker only once it
	// is closed.
	streaming?: boolean;
	// The sources that citation markers refer to by id.
	sources?: SourceMap;
}) {
	const shown = useMemo(() => {
		const open = streaming ? openCitationMarkerStart(source) : null;
		return open === null ? source : source.slice(0, open);
	}, [source, streaming]);
	const blocks = useMemo(
		() => splitBlockRanges(shown, { mathDelimiters }),
		[shown, mathDelimiters],
	);
	const openMark = useRef(onOpenMark);
	useEffect(() => {
		openMark.current = onOpenMark;
	});
	const register = useCallback(
		(root: HTMLDivElement) => {
			const unregister = registerSourceRoot(root, source);
			const unlisten = listenToMarks(root, (id) => openMark.current?.(id));
			const unlistenClicks = listenToTripleClicks(root);
			return () => {
				unlistenClicks();
				unlisten();
				unregister();
			};
		},
		[source],
	);
	const context = useMemo(
		() => ({ streaming, diagrams, sources }),
		[streaming, diagrams, sources],
	);
	return (
		<MarkdownContext value={context}>
			<div
				ref={sourcePositions ? register : undefined}
				className={cn("min-w-0 break-words", className)}
				{...(sourcePositions ? { [SOURCE_ROOT_ATTRIBUTE]: "" } : {})}
			>
				{blocks.map((block, index) => (
					// Blocks only change at the end while streaming, so the index is stable.
					<MarkdownBlock
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						key={index}
						source={block.source}
						offset={sourcePositions ? block.offset : undefined}
						edits={block.edits}
						marks={marks}
					/>
				))}
			</div>
		</MarkdownContext>
	);
}
