import { cn } from "cn";
import {
	type ComponentPropsWithoutRef,
	type ReactNode,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { TEXTAREA_TEXT } from "./textarea.tsx";

function follow(field: HTMLTextAreaElement, layer: HTMLElement): void {
	// A scrollbar that takes up space, not the rounding of these numbers.
	const beside = field.offsetWidth - field.clientWidth - 2 * field.clientLeft;
	layer.style.scrollbarGutter = beside >= 2 ? "stable" : "";
	layer.scrollTop = field.scrollTop;
}

// Tells the styles where the line with the caret is.
function markComposedLine(
	field: HTMLTextAreaElement,
	layer: HTMLElement,
): void {
	const before = field.value.slice(0, field.selectionStart);
	const line = layer.firstElementChild?.children[before.split("\n").length - 1];
	const wrapper = layer.parentElement;
	if (line === undefined || wrapper === null) return;
	const { top, bottom } = line.getBoundingClientRect();
	const origin = layer.getBoundingClientRect().top;
	wrapper.style.setProperty("--composed-top", `${top - origin}px`);
	wrapper.style.setProperty("--composed-bottom", `${bottom - origin}px`);
}

// A textarea whose text is drawn by `layer`, an element for each line laid over
// it, which must differ from the text only in its colors. Without `layer` it
// draws its text itself, as it does with the line an input method is composing
// in: the underlines of that are drawn in the color of the textarea's own text.
//
// It looks like `Textarea`, but the box is the wrapper's, for the composed line
// to be all that is seen of the textarea meanwhile.
function LayeredTextarea({
	layer,
	className,
	onScroll,
	onCompositionStart,
	onCompositionEnd,
	...props
}: ComponentPropsWithoutRef<"textarea"> & { layer: ReactNode }) {
	const fieldRef = useRef<HTMLTextAreaElement>(null);
	const layerRef = useRef<HTMLDivElement>(null);
	const [composing, setComposing] = useState(false);
	const layered = layer !== undefined;
	const composed = layered && composing;

	useLayoutEffect(() => {
		const { current: field } = fieldRef;
		const { current: element } = layerRef;
		if (!layered || field === null || element === null) return;
		const update = () => follow(field, element);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(field);
		return () => observer.disconnect();
	}, [layered]);

	const updateComposedLine = () => {
		if (!composed || fieldRef.current === null || layerRef.current === null) {
			return;
		}
		markComposedLine(fieldRef.current, layerRef.current);
	};
	useLayoutEffect(updateComposedLine);

	return (
		<div
			data-composing={composed ? "" : undefined}
			className={cn(
				"group/layered relative rounded-lg transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:bg-input/50 has-disabled:opacity-50 has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 dark:bg-input/30 dark:has-disabled:bg-input/80 dark:has-aria-invalid:ring-destructive/40",
				// The border, drawn over that of the textarea.
				"before:pointer-events-none before:absolute before:inset-0 before:rounded-lg before:border before:border-input before:transition-colors has-focus-visible:before:border-ring has-aria-invalid:before:border-destructive dark:has-aria-invalid:before:border-destructive/50",
			)}
		>
			<textarea
				data-slot="textarea"
				{...props}
				ref={fieldRef}
				className={cn(
					"block field-sizing-content min-h-16 w-full border border-transparent bg-transparent outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed",
					"group-data-composing/layered:mask-[linear-gradient(transparent_var(--composed-top),black_var(--composed-top),black_var(--composed-bottom),transparent_var(--composed-bottom))]",
					TEXTAREA_TEXT,
					// Not `color`, which is the caret's too.
					layered && !composed && "[-webkit-text-fill-color:transparent]",
					className,
				)}
				onScroll={(event) => {
					if (layerRef.current !== null) {
						follow(event.currentTarget, layerRef.current);
					}
					updateComposedLine();
					onScroll?.(event);
				}}
				onCompositionStart={(event) => {
					setComposing(true);
					onCompositionStart?.(event);
				}}
				onCompositionEnd={(event) => {
					setComposing(false);
					onCompositionEnd?.(event);
				}}
			/>
			{layered && (
				// `inert` also keeps it from being found and selected in the page.
				//
				// It is as wide as the textarea, with the same border and padding,
				// for the browser to get the same width for the text: one that is
				// measured is rounded, and a line may then wrap elsewhere.
				<div
					ref={layerRef}
					data-slot="textarea-layer"
					aria-hidden="true"
					inert
					className="pointer-events-none absolute inset-0 overflow-hidden border border-transparent group-data-composing/layered:mask-[linear-gradient(black_var(--composed-top),transparent_var(--composed-top),transparent_var(--composed-bottom),black_var(--composed-bottom))]"
				>
					<div
						className={cn(
							"text-start wrap-break-word whitespace-pre-wrap",
							TEXTAREA_TEXT,
							// iOS has 3px of its own inside a textarea's padding.
							"supports-[-webkit-touch-callout:none]:px-[calc(--spacing(2.5)+3px)]",
						)}
					>
						{layer}
					</div>
				</div>
			)}
		</div>
	);
}

export { LayeredTextarea };
