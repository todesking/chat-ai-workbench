import { cn } from "cn";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	type ColorScheme,
	useColorScheme,
} from "../../lib/use-color-scheme.ts";
import { Button } from "../ui/button.tsx";
import { type BlockMark, CodeBlock, CodeBlockFrame } from "./code-block.tsx";
import { limitShrinking } from "./diagram-scale.ts";
import { renderMermaid } from "./mermaid.ts";

type View = "diagram" | "source";

type Drawn = { code: string; scheme: ColorScheme } & (
	| { svg: string }
	| { error: string }
);

function ViewToggle({
	view,
	onChange,
}: {
	view: View;
	onChange: (view: View) => void;
}) {
	const option = (value: View, label: string) => (
		<Button
			variant="ghost"
			size="xs"
			aria-pressed={view === value}
			className={cn(view === value && "bg-muted text-foreground")}
			onClick={() => onChange(value)}
		>
			{label}
		</Button>
	);
	return (
		<fieldset aria-label="View" className="mr-1 flex items-center">
			{option("diagram", "Diagram")}
			{option("source", "Source")}
		</fieldset>
	);
}

function Placeholder({ children }: { children: string }) {
	return (
		<div className="m-3 rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
			{children}
		</div>
	);
}

function Diagram({ svg }: { svg: string }) {
	const ref = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: again for each SVG
	useLayoutEffect(() => {
		const element = ref.current?.querySelector("svg");
		if (element != null) limitShrinking(element);
	}, [svg]);
	return (
		<div
			ref={ref}
			data-mermaid-diagram=""
			className="overflow-x-auto p-3"
			// The SVG comes from mermaid with `securityLevel: "strict"`.
			// biome-ignore lint/security/noDangerouslySetInnerHtml: see above
			dangerouslySetInnerHTML={{ __html: svg }}
		/>
	);
}

// A `mermaid` code block, drawn as a diagram unless switched to its source.
// `pending` (a block still streaming in) shows a placeholder instead of
// drawing a partial diagram. A diagram that cannot be drawn shows its source
// with the error.
export function MermaidBlock({
	code,
	pending,
	mark,
	attributes,
}: {
	code: string;
	pending: boolean;
	mark: BlockMark | undefined;
	attributes: Record<`data-source-${string}`, string>;
}) {
	const [view, setView] = useState<View>("diagram");
	const scheme = useColorScheme();
	const [drawn, setDrawn] = useState<Drawn>();

	useEffect(() => {
		if (pending) return;
		let cancelled = false;
		renderMermaid(code, scheme).then(
			(svg) => {
				if (!cancelled) setDrawn({ code, scheme, svg });
			},
			(error: unknown) => {
				if (cancelled) return;
				setDrawn({
					code,
					scheme,
					error: error instanceof Error ? error.message : String(error),
				});
			},
		);
		return () => {
			cancelled = true;
		};
	}, [code, scheme, pending]);

	// A diagram drawn in the other scheme stays until it is drawn again.
	const current = !pending && drawn?.code === code ? drawn : undefined;
	const failed = current !== undefined && "error" in current;
	const showsCode = view === "source" || failed;
	const body =
		view === "source" || failed ? undefined : current === undefined ? (
			<Placeholder>
				{pending
					? "Diagram (waiting for the end of the block)…"
					: "Drawing the diagram…"}
			</Placeholder>
		) : (
			<Diagram svg={current.svg} />
		);
	const notice =
		view === "diagram" && failed ? (
			<p role="alert" className="border-b px-3 py-1.5 text-xs text-destructive">
				Could not draw the diagram: {current.error}
			</p>
		) : undefined;

	// Selections in the diagram quote the whole block (see `quoteOfRange`).
	const { "data-source-body": _, ...rest } = attributes;
	const frameAttributes = showsCode
		? attributes
		: rest["data-source-leaf"] === undefined
			? rest
			: { ...rest, "data-source-leaf": "atomic" };

	return (
		<CodeBlockFrame mark={mark} attributes={frameAttributes}>
			<CodeBlock
				code={code}
				language="mermaid"
				markId={mark?.id}
				markLabel={mark?.label}
				actions={<ViewToggle view={view} onChange={setView} />}
				notice={notice}
				body={body}
			/>
		</CodeBlockFrame>
	);
}
