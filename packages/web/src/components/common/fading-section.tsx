import { cn } from "cn";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";

// Whether `edge` is scrolled out of `scroller`.
function useScrolledOut(
	scroller: RefObject<HTMLElement | null>,
	edge: RefObject<HTMLElement | null>,
): boolean {
	const [out, setOut] = useState(false);
	useEffect(() => {
		if (edge.current === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => setOut(entries.at(-1)?.isIntersecting === false),
			{ root: scroller.current },
		);
		observer.observe(edge.current);
		return () => observer.disconnect();
	}, [scroller, edge]);
	return out;
}

// A scrolling part of the sidebar, whose content fades into the background at
// the top and the bottom while it goes on there. With `stickyHeadings`, the
// content has headings that stick to the top: they are as high as `top-5`, and
// above the fade (`z-2`), which starts below them.
export function FadingSection({
	label,
	stickyHeadings = false,
	className,
	children,
}: {
	label?: string;
	stickyHeadings?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const scroller = useRef<HTMLElement>(null);
	const start = useRef<HTMLDivElement>(null);
	const end = useRef<HTMLDivElement>(null);
	const moreAbove = useScrolledOut(scroller, start);
	const moreBelow = useScrolledOut(scroller, end);
	const fade =
		"pointer-events-none absolute inset-x-0 h-6 from-sidebar to-transparent transition-opacity";
	return (
		<div className={cn("relative flex min-h-0 flex-col", className)}>
			{/* The scroll padding keeps a row the focus moves to out of the fades.

			    A browser chooses what to scroll when the scrolling starts: at the
			    list's end that would be nothing or the window, which then keeps the
			    scrolling when it turns back. Containing it makes that the list. Do
			    not do so around a text field, where Chromium on macOS then ignores
			    Home and End. */}
			<section
				ref={scroller}
				aria-label={label}
				className={cn(
					"isolate min-h-0 flex-1 scroll-pb-6 overflow-y-auto overscroll-y-contain",
					stickyHeadings ? "scroll-pt-11" : "scroll-pt-6",
				)}
			>
				<div className="relative">
					{/* In the scroller, so that the headings can be above it. */}
					<div
						aria-hidden
						className={cn(
							"pointer-events-none sticky z-1 h-0",
							stickyHeadings ? "top-5" : "top-0",
						)}
					>
						<div
							data-fade="top"
							className={cn(
								fade,
								"top-0 bg-linear-to-b",
								!moreAbove && "opacity-0",
							)}
						/>
					</div>
					<div className="flex flex-col gap-1">{children}</div>
					<div ref={start} className="absolute top-0 h-px w-full" />
					<div ref={end} className="absolute bottom-0 h-px w-full" />
				</div>
			</section>
			<div
				aria-hidden
				data-fade="bottom"
				className={cn(
					fade,
					"bottom-0 bg-linear-to-t",
					!moreBelow && "opacity-0",
				)}
			/>
		</div>
	);
}
