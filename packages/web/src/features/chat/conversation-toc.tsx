import { cn } from "cn";
import { useLayoutEffect, useRef } from "react";
import { Button } from "../../components/ui/button.tsx";
import type { TocItem, TocTarget } from "./conversation-toc.ts";

function ReplyVersions({ count }: { count: number }) {
	const description = `${count} versions of the reply`;
	return (
		<span
			title={description}
			className="relative ml-auto shrink-0 pl-1 font-normal text-muted-foreground tabular-nums"
		>
			<span aria-hidden>{count}</span>
			<span className="sr-only">{description}</span>
		</span>
	);
}

function TocList({
	items,
	activeKey,
	nested,
	onSelect,
}: {
	items: readonly TocItem[];
	activeKey: string | undefined;
	nested: boolean;
	onSelect: (target: TocTarget) => void;
}) {
	return (
		<ul className={cn("flex flex-col", nested && "pl-3")}>
			{items.map((item) => {
				const active = item.key === activeKey;
				return (
					<li key={item.key}>
						<Button
							variant="ghost"
							size="sm"
							data-toc-key={item.key}
							aria-current={active ? "location" : undefined}
							title={item.title}
							className={cn(
								"w-full justify-start font-normal text-muted-foreground",
								!nested && "font-medium",
								active && "bg-muted text-foreground",
							)}
							onClick={() => onSelect(item.target)}
						>
							<span className="min-w-0 truncate">{item.label}</span>
							{item.replyVersions !== undefined && (
								<>
									{/* Parts the label from the count in the button's name. */}{" "}
									<ReplyVersions count={item.replyVersions} />
								</>
							)}
						</Button>
						{item.children.length > 0 && (
							<TocList
								items={item.children}
								activeKey={activeKey}
								nested
								onSelect={onSelect}
							/>
						)}
					</li>
				);
			})}
		</ul>
	);
}

// The table of contents of the main thread, scrolling on its own and
// keeping the entry being read in view.
export function ConversationToc({
	items,
	activeKey,
	onSelect,
	className,
}: {
	items: readonly TocItem[];
	activeKey: string | undefined;
	onSelect: (target: TocTarget) => void;
	className?: string;
}) {
	const scroller = useRef<HTMLElement>(null);

	useLayoutEffect(() => {
		const container = scroller.current;
		if (container === null || activeKey === undefined) return;
		const entry = [
			...container.querySelectorAll<HTMLElement>("[data-toc-key]"),
		].find((element) => element.dataset.tocKey === activeKey);
		if (entry === undefined) return;
		const box = container.getBoundingClientRect();
		const rect = entry.getBoundingClientRect();
		if (rect.top < box.top) container.scrollTop -= box.top - rect.top;
		else if (rect.bottom > box.bottom) {
			container.scrollTop += rect.bottom - box.bottom;
		}
	}, [activeKey]);

	return (
		<nav
			ref={scroller}
			aria-label="Table of contents"
			className={cn("overflow-y-auto overscroll-y-contain p-2", className)}
		>
			{items.length === 0 ? (
				<p className="px-2 py-1 text-xs text-muted-foreground">
					No messages yet.
				</p>
			) : (
				<TocList
					items={items}
					activeKey={activeKey}
					nested={false}
					onSelect={onSelect}
				/>
			)}
		</nav>
	);
}
