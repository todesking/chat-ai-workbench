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
	const content = layer.firstElementChild;
	if (!(content instanceof HTMLElement)) return;
	// Without the scrollbar, when it takes up space.
	content.style.width = `${field.clientWidth}px`;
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
			className="group/layered relative rounded-lg border border-input transition-colors has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:bg-input/50 has-disabled:opacity-50 has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 dark:bg-input/30 dark:has-disabled:bg-input/80 dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40"
		>
			<textarea
				data-slot="textarea"
				{...props}
				ref={fieldRef}
				className={cn(
					// Its border lies under the wrapper's.
					"-m-px block field-sizing-content min-h-16 w-[calc(100%+2px)] border border-transparent bg-transparent outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed",
					"group-data-composing/layered:mask-[linear-gradient(transparent_var(--composed-top),black_var(--composed-top),black_var(--composed-bottom),transparent_var(--composed-bottom))] group-data-composing/layered:mask-origin-padding",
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
				<div
					ref={layerRef}
					data-slot="textarea-layer"
					aria-hidden="true"
					inert
					className="pointer-events-none absolute inset-0 overflow-hidden group-data-composing/layered:mask-[linear-gradient(black_var(--composed-top),transparent_var(--composed-top),transparent_var(--composed-bottom),black_var(--composed-bottom))]"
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
