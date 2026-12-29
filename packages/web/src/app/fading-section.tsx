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

// A scrolling section of the sidebar, whose content fades into the background
// at the top and the bottom while it goes on there.
export function FadingSection({
	label,
	children,
}: {
	label: string;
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
		<div className="relative flex min-h-0 flex-1 flex-col">
			{/* The scroll padding keeps a row the focus moves to out of the fades. */}
			<section
				ref={scroller}
				aria-label={label}
				className="min-h-0 flex-1 scroll-py-6 overflow-y-auto"
			>
				<div className="relative flex flex-col gap-1">
					{children}
					<div ref={start} className="absolute top-0 h-px w-full" />
					<div ref={end} className="absolute bottom-0 h-px w-full" />
				</div>
			</section>
			<div
				aria-hidden
				className={cn(fade, "top-0 bg-linear-to-b", !moreAbove && "opacity-0")}
			/>
			<div
				aria-hidden
				className={cn(
					fade,
					"bottom-0 bg-linear-to-t",
					!moreBelow && "opacity-0",
				)}
			/>
		</div>
	);
}
