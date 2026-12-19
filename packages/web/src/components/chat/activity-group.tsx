import { ChevronRight } from "lucide-react";
import { useState } from "react";
import {
	type ActivityItem,
	activityErrorCount,
	activityStatus,
	activitySummary,
} from "../../lib/tool-parts.ts";
import { Markdown } from "../markdown/markdown.tsx";
import { ToolCall, ToolStatusLabel } from "../tools/tool-call.tsx";
import { Button } from "../ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible.tsx";

// Consecutive reasoning parts and tool calls of a reply, collapsed into one.
// Open while the reply is being written and closed once it is done, unless
// the user has opened or closed it by hand.
export function ActivityGroup({
	items,
	generating,
}: {
	items: readonly ActivityItem[];
	generating: boolean;
}) {
	const [chosen, setChosen] = useState<boolean | null>(null);
	const open = chosen ?? generating;
	const status = activityStatus(items, generating);
	return (
		<Collapsible
			open={open}
			onOpenChange={setChosen}
			className="rounded-md border border-border"
		>
			<CollapsibleTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="w-full justify-start font-normal"
				>
					<ChevronRight className={open ? "rotate-90" : undefined} />
					<span className="min-w-0 truncate text-muted-foreground">
						{activitySummary(items)}
					</span>
					<span className="ml-auto" />
					{status !== null && (
						<ToolStatusLabel
							status={status}
							count={
								status === "error"
									? activityErrorCount(items, generating)
									: undefined
							}
						/>
					)}
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-2 border-t border-border p-3">
				{items.map((item) =>
					item.kind === "reasoning" ? (
						<Markdown
							key={item.index}
							source={item.part.text}
							className="text-sm text-muted-foreground"
							streaming={generating}
						/>
					) : (
						<ToolCall
							key={item.index}
							call={item.call}
							result={item.result}
							generating={generating}
						/>
					),
				)}
			</CollapsibleContent>
		</Collapsible>
	);
}
