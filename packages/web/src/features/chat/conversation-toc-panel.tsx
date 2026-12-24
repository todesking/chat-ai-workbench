import { useRef } from "react";
import { Sheet, SheetContent, SheetTitle } from "../../components/ui/sheet.tsx";
import { ConversationToc } from "./conversation-toc.tsx";
import type { useConversationToc } from "./use-conversation-toc.ts";
import type { TocPanel } from "./use-toc-panel.ts";

// The table of contents where `panel` puts it: a column or a sheet.
export function ConversationTocPanel({
	panel,
	toc,
}: {
	panel: TocPanel;
	toc: ReturnType<typeof useConversationToc>;
}) {
	const jumped = useRef(false);

	return (
		<>
			{panel.inline && (
				<ConversationToc
					items={toc.items}
					activeKey={toc.activeKey}
					onSelect={toc.jump}
					className="w-64 shrink-0 border-l"
				/>
			)}
			{panel.inSheet && (
				<Sheet
					open={panel.sheetOpen}
					onOpenChange={(open) => {
						if (!open) panel.closeSheet();
					}}
				>
					<SheetContent
						aria-describedby={undefined}
						className="gap-0 p-0"
						// The button's tooltip would cover the place jumped to.
						onCloseAutoFocus={(event) => {
							if (jumped.current) event.preventDefault();
							jumped.current = false;
						}}
					>
						<SheetTitle className="py-4 pr-12 pl-4">
							Table of contents
						</SheetTitle>
						<ConversationToc
							items={toc.items}
							activeKey={toc.activeKey}
							onSelect={(target) => {
								toc.jump(target);
								jumped.current = true;
								panel.closeSheet();
							}}
							className="min-h-0 flex-1"
						/>
					</SheetContent>
				</Sheet>
			)}
		</>
	);
}
