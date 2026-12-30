import { cn } from "cn";
import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import {
	DEFAULT_SIDEBAR_WIDTH,
	draggedSidebarWidth,
	readSidebarWidth,
	writeSidebarWidth,
} from "./sidebar-width.ts";

// Gives the sidebar, its child, the width the user has dragged its edge to. The
// width is kept here, so that dragging renders neither the sidebar nor the page.
export function ResizableSidebar({ children }: { children: ReactNode }) {
	const [width, setWidth] = useState(readSidebarWidth);
	return (
		// `max-w-1/2` is the limit of `shownSidebarWidth`, following the window.
		<div className="relative flex max-w-1/2 shrink-0" style={{ width }}>
			{children}
			<ResizeHandle width={width} onChange={setWidth} />
		</div>
	);
}

function ResizeHandle({
	width,
	onChange,
}: {
	width: number;
	onChange: (width: number) => void;
}) {
	const drag = useRef<{ x: number; from: number; width: number }>(null);
	const [dragging, setDragging] = useState(false);

	const start = (event: PointerEvent) => {
		// On macOS, Ctrl and a click open the context menu.
		if (event.button !== 0 || event.ctrlKey) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = { x: event.clientX, from: width, width };
		setDragging(true);
	};

	const move = (event: PointerEvent) => {
		const { current } = drag;
		if (current === null) return;
		current.width = draggedSidebarWidth(
			current.from,
			event.clientX - current.x,
			window.innerWidth,
		);
		onChange(current.width);
	};

	const finish = () => {
		if (drag.current === null) return;
		writeSidebarWidth(drag.current.width);
		drag.current = null;
		setDragging(false);
	};

	return (
		// From the sidebar's border outwards, clear of its lists' scroll bars.
		// biome-ignore lint/a11y/useSemanticElements: an <hr> cannot have children
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label="Edge of the sidebar"
			className="group absolute inset-y-0 -right-1.75 z-20 w-2 cursor-col-resize no-hover:hidden"
			// Keeps the drag from selecting text and from taking the focus.
			onMouseDown={(event) => event.preventDefault()}
			onPointerDown={start}
			onPointerMove={move}
			onLostPointerCapture={finish}
			onDoubleClick={() => {
				onChange(DEFAULT_SIDEBAR_WIDTH);
				writeSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
			}}
		>
			<div
				className={cn(
					"absolute inset-y-0 left-px w-0.5 -translate-x-1/2 bg-ring opacity-0 transition-opacity group-hover:opacity-100",
					dragging && "opacity-100",
				)}
			/>
			{/* Keeps the cursor wherever the pointer goes. */}
			{dragging && <div className="fixed inset-0 cursor-col-resize" />}
		</div>
	);
}
