import { ArrowLeft, X } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import type { SubmitKey } from "../../../api/types.ts";
import { IconTooltip } from "../../../components/common/icon-tooltip.tsx";
import {
	toAnotherPage,
	useUnsavedChanges,
} from "../../../components/common/unsaved-changes.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { isEmptyPatch } from "../../settings/settings-patch.ts";
import { asideComposerText } from "../chat-api.ts";
import { asideDraftKey } from "../composer/composer-draft.ts";
import { ThreadComposer } from "../composer/thread-composer.tsx";
import {
	type ComposerInput,
	useComposerInput,
} from "../composer/use-composer-input.ts";
import { quotePreview } from "../message-text.ts";
import { type ThreadContext, ThreadMessages } from "../thread-messages.tsx";
import { useHeightProperty } from "../use-height-property.ts";
import { useScrollToEnd } from "../use-scroll-to-end.ts";
import type { Thread } from "../use-thread.ts";
import type { AsidePane as AsidePaneState } from "./use-aside.ts";

const AsideInputContext = createContext<ComposerInput | null>(null);

// Keeps the unsent message of the aside pane in it. It goes around the frame
// of the pane, which is another element on wide and narrow screens, so that
// the message stays when the width changes.
export function AsideInputProvider({
	conversationId,
	pane,
	children,
}: {
	conversationId: string;
	pane: AsidePaneState;
	children: ReactNode;
}) {
	const input = useComposerInput({
		// Not a `key` on this component, which would slide the narrow screen's
		// sheet in again whenever another aside is opened in it.
		session: pane.session,
		// Drafts of an aside not created yet are not saved.
		draftKey:
			pane.rootId === undefined
				? undefined
				: asideDraftKey(conversationId, pane.rootId),
		initialText:
			pane.kind === "draft" ? asideComposerText(pane.quote) : undefined,
	});
	useUnsavedChanges(
		{
			unsaved:
				pane.kind === "draft" &&
				!input.submitting &&
				(input.changed || !isEmptyPatch(pane.thread.settingsPatch)),
			target: "the new aside",
			// It stays in the pane whatever aside the URL is about.
			isLostBy: toAnotherPage,
		},
		pane.draftChanges,
	);
	return <AsideInputContext value={input}>{children}</AsideInputContext>;
}

// Apart from the pane so that typing does not render its messages again.
function AsideComposer(props: {
	thread: Thread;
	submitKey: SubmitKey;
	autoFocus: boolean;
}) {
	const input = useContext(AsideInputContext);
	if (input === null) throw new Error("No AsideInputProvider");
	return <ThreadComposer {...props} input={input} />;
}

// The contents of the aside pane, inside an `AsideInputProvider` and its
// thread's `ThreadInputs`: the quote, the aside from its root down and its own
// composer. The context up to the source reply is shown on the main thread, so
// it is not repeated here.
export function AsidePane({
	pane,
	fresh,
	context,
	onShowSource,
	onClose,
}: {
	pane: AsidePaneState;
	// Whether the conversation is not being fetched.
	fresh: boolean;
	context: ThreadContext;
	onShowSource: (messageId: string) => void;
	onClose: () => void;
}) {
	const { thread, outerId } = pane;
	const end = useScrollToEnd(
		thread.path.length,
		thread.leafLive?.content,
		thread.generatingId !== null,
		fresh,
	);
	// Written on this pane's box, so the replies in it stick above its own
	// composer.
	const composer = useHeightProperty("--composer-height");

	// Not shrunk in the narrow screen's sheet, a flex column: this box must be
	// as high as its content for the header to stick and for `useScrollToEnd`
	// to see the content grow.
	return (
		<div className="flex min-h-full shrink-0 flex-col">
			<header className="sticky top-0 z-10 flex items-start gap-1 border-b bg-background px-4 py-3">
				{outerId !== undefined && (
					<IconTooltip label="Back to the outer aside">
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Back to the outer aside"
							onClick={() => context.onShowAside(outerId)}
						>
							<ArrowLeft />
						</Button>
					</IconTooltip>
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
				<IconTooltip label="Close aside">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Close aside"
						onClick={onClose}
					>
						<X />
					</Button>
				</IconTooltip>
			</header>
			<div className="flex flex-1 flex-col gap-6 px-6 pt-4 pb-6">
				<ThreadMessages thread={thread} context={context} />
				<div ref={end.ref} />
			</div>
			<div
				ref={composer}
				className="sticky bottom-0 z-10 bg-background px-6 pb-6"
			>
				<AsideComposer
					key={pane.session}
					thread={thread}
					submitKey={context.submitKey}
					autoFocus={pane.kind === "draft"}
				/>
			</div>
		</div>
	);
}
