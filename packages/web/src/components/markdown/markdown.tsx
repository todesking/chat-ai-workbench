import "katex/dist/katex.min.css";
import { cn } from "cn";
import type { Element, ElementContent } from "hast";
import { memo, useMemo } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { CodeBlock } from "./code-block.tsx";
import { normalizeMathDelimiters } from "./math-delimiters.ts";

// Shared by the renderer and splitBlocks. The CJK plugins must come after
// remark-gfm. A single `$` is not math so that amounts of money stay text.
const REMARK_PLUGINS = [
	remarkGfm,
	remarkCjkFriendly,
	remarkCjkFriendlyGfmStrikethrough,
	[remarkMath, { singleDollarTextMath: false }],
] satisfies Options["remarkPlugins"];

// rehype-katex replaces the `pre` / `code` elements that hold math, so the
// code components below never see math.
const REHYPE_PLUGINS = [
	[rehypeKatex, { errorColor: "var(--destructive)" }],
] satisfies Options["rehypePlugins"];

function textContent(node: ElementContent): string {
	if (node.type === "text") return node.value;
	if (node.type === "element") return node.children.map(textContent).join("");
	return "";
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
				"rounded-sm bg-muted px-1 py-0.5 font-mono text-sm",
				className,
			)}
			{...props}
		/>
	),
	pre: ({ node }) => {
		const { code, language } = codeOf(node);
		return (
			<div className="my-3">
				<CodeBlock code={code} language={language} />
			</div>
		);
	},
};

const MarkdownBlock = memo(function MarkdownBlock({
	source,
}: {
	source: string;
}) {
	return (
		<ReactMarkdown
			remarkPlugins={REMARK_PLUGINS}
			rehypePlugins={REHYPE_PLUGINS}
			components={COMPONENTS}
		>
			{source}
		</ReactMarkdown>
	);
});

const parser = unified().use(remarkParse).use(REMARK_PLUGINS);

// Splits the source into top-level blocks so that, while a message streams in,
// only the last block re-renders. Definitions can be referenced from any block,
// so documents containing them are rendered as a whole.
export function splitBlocks(source: string): string[] {
	const tree = parser.parse(source);
	const blocks: string[] = [];
	for (const node of tree.children) {
		if (node.type === "definition" || node.type === "footnoteDefinition") {
			return [source];
		}
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) return [source];
		blocks.push(source.slice(start, end));
	}
	return blocks;
}

export function Markdown({
	source,
	className,
}: {
	source: string;
	className?: string;
}) {
	const blocks = useMemo(
		() => splitBlocks(normalizeMathDelimiters(source)),
		[source],
	);
	return (
		<div className={cn("min-w-0 break-words", className)}>
			{blocks.map((block, index) => (
				// Blocks only change at the end while streaming, so the index is stable.
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				<MarkdownBlock key={index} source={block} />
			))}
		</div>
	);
}
