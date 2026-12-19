import { ArrowLeft, X } from "lucide-react";
import type { Message, SubmitKey } from "../../lib/api-types.ts";
import { asideComposerText } from "../../lib/chat-api.ts";
import { asideDraftKey } from "../../lib/composer-draft.ts";
import type { AsideGroup } from "../../lib/conversation-tree.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { quotePreview } from "../../lib/message-text.ts";
import { Button } from "../ui/button.tsx";
import { ThreadComposer } from "./thread-composer.tsx";
import { ThreadMessages } from "./thread-messages.tsx";
import { useComposerHeight } from "./use-composer-height.ts";
import type { AsidePane as AsidePaneState } from "./use-conversation-chat.ts";
import { useScrollToEnd } from "./use-scroll-to-end.ts";

// The contents of the aside pane: the quote, the aside from its root down
// and its own composer. The context up to the source reply is shown on the
// main thread, so it is not repeated here.
export function AsidePane({
	conversationId,
	pane,
	submitKey,
	liveOf,
	parentOf,
	asideGroupsOf,
	onShowAside,
	onShowDetails,
	onShowSource,
	onClose,
}: {
	conversationId: string;
	pane: AsidePaneState;
	submitKey: SubmitKey;
	liveOf: (message: Message) => LiveGeneration | undefined;
	parentOf: (message: Message) => Message | undefined;
	asideGroupsOf: (replyId: string) => readonly AsideGroup[];
	onShowAside: (messageId: string) => void;
	onShowDetails: (generationId: string) => void;
	onShowSource: (messageId: string) => void;
	onClose: () => void;
}) {
	const { thread, outerId } = pane;
	const end = useScrollToEnd(
		thread.path.length,
		thread.leafLive?.content,
		thread.generatingId !== null,
	);
	// Written on this pane's box, so the replies in it stick above its own
	// composer.
	const composer = useComposerHeight();
	// Drafts of an aside not created yet are not saved.
	const draftKey =
		pane.rootId === undefined
			? undefined
			: asideDraftKey(conversationId, pane.rootId);

	return (
		<div className="flex min-h-full flex-col">
			<header className="sticky top-0 z-10 flex items-start gap-1 border-b bg-background px-4 py-3">
				{outerId !== undefined && (
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Back to the outer aside"
						title="Back to the outer aside"
						onClick={() => onShowAside(outerId)}
					>
						<ArrowLeft />
					</Button>
				)}
				<Button
					variant="ghost"
					title="Show the quoted reply"
					className="h-auto min-w-0 flex-1 justify-start py-1 text-left font-normal whitespace-normal"
					onClick={() => onShowSource(pane.sourceId)}
				>
					<span className="line-clamp-2 border-l-2 pl-2 wrap-anywhere text-muted-foreground">
						{quotePreview(pane.quote)}
					</span>
				</Button>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Close aside"
					title="Close aside"
					onClick={onClose}
				>
					<X />
				</Button>
			</header>
			<div className="flex flex-1 flex-col gap-6 px-6 pt-4 pb-6">
				<ThreadMessages
					thread={thread}
					submitKey={submitKey}
					liveOf={liveOf}
					parentOf={parentOf}
					asideGroupsOf={asideGroupsOf}
					onShowAside={onShowAside}
					onShowDetails={onShowDetails}
				/>
				<div ref={end.ref} />
			</div>
			<div
				ref={composer}
				className="sticky bottom-0 z-10 bg-background px-6 pb-6"
			>
				<ThreadComposer
					key={pane.session}
					thread={thread}
					submitKey={submitKey}
					autoFocus={pane.kind === "draft"}
					draftKey={draftKey}
					initialText={
						pane.kind === "draft" ? asideComposerText(pane.quote) : undefined
					}
				/>
			</div>
		</div>
	);
}
