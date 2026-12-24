import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Activity, ChevronRight, ListTree, Search, X } from "lucide-react";
import { type ReactNode, Suspense, useCallback, useRef, useState } from "react";
import { AsideOpenerContext } from "../components/chat/aside-opener.ts";
import {
	AsideInputProvider,
	AsidePane,
} from "../components/chat/aside-pane.tsx";
import { ConversationToc } from "../components/chat/conversation-toc.tsx";
import { IconTooltip } from "../components/chat/icon-tooltip.tsx";
import { SelectionAsk } from "../components/chat/selection-ask.tsx";
import { ThreadComposer } from "../components/chat/thread-composer.tsx";
import { ThreadMessages } from "../components/chat/thread-messages.tsx";
import { useConversationChat } from "../components/chat/use-conversation-chat.ts";
import { useConversationToc } from "../components/chat/use-conversation-toc.ts";
import { useHeightProperty } from "../components/chat/use-height-property.ts";
import { useScrollToEnd } from "../components/chat/use-scroll-to-end.ts";
import { useScrollToHit } from "../components/chat/use-scroll-to-hit.ts";
import { useSearchHighlight } from "../components/chat/use-search-highlight.ts";
import { useThreadScrollRestoration } from "../components/chat/use-thread-scroll-restoration.ts";
import { RefetchNotice } from "../components/common/load-error.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { useDocumentTitle } from "../components/common/use-document-title.ts";
import { UNTITLED } from "../components/conversations/conversation-list.tsx";
import { LazyGenerationDetailsSheet } from "../components/settings/lazy.ts";
import { Button } from "../components/ui/button.tsx";
import { Sheet, SheetContent, SheetTitle } from "../components/ui/sheet.tsx";
import { conversationDraftKey } from "../lib/composer-draft.ts";
import {
	validateConversationSearch,
	withoutSearchHit,
} from "../lib/conversation-search.ts";
import {
	appSettingsQuery,
	DEFAULT_SUBMIT_KEY,
	projectQuery,
} from "../lib/queries.ts";
import { readTocShown, writeTocShown } from "../lib/toc-state.ts";
import { useMediaQuery, WIDE_LAYOUT_QUERY } from "../lib/use-media-query.ts";

const route = getRouteApi("/c/$conversationId");

export function ConversationRoute() {
	const { conversationId } = route.useParams();
	// The router keeps unvalidated keys from the URL alongside the validated
	// ones, so the search is validated again here.
	const { m, aside, hit, q } = route.useSearch({
		select: validateConversationSearch,
	});
	return (
		<ConversationPage
			key={conversationId}
			conversationId={conversationId}
			messageId={m}
			asideId={aside}
			hitId={hit}
			searchQuery={q}
		/>
	);
}

// Side by side with the main thread on wide screens, over it otherwise.
function AsideFrame({
	wide,
	onClose,
	children,
}: {
	wide: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	if (wide) {
		return (
			<aside
				aria-label="Aside"
				className="min-w-0 flex-1 overflow-y-auto border-l"
			>
				{children}
			</aside>
		);
	}
	return (
		<Sheet
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			{/* Closed with its close button only: Escape is for the composer and
			    editors in it, and a stray click would lose a draft. */}
			<SheetContent
				showCloseButton={false}
				aria-describedby={undefined}
				onEscapeKeyDown={(event) => event.preventDefault()}
				onInteractOutside={(event) => event.preventDefault()}
				onOpenAutoFocus={(event) => event.preventDefault()}
				onCloseAutoFocus={(event) => event.preventDefault()}
				// The header, the composer and the replies' last rows paint the
				// page's background over the text scrolling under them.
				className="w-full gap-0 overflow-y-auto bg-background p-0 text-foreground sm:max-w-xl"
			>
				<SheetTitle className="sr-only">Aside</SheetTitle>
				{children}
			</SheetContent>
		</Sheet>
	);
}

// The project a conversation is in, linking to the project's page; nothing
// until the project is loaded.
function ProjectCrumb({ projectId }: { projectId: string }) {
	const project = useQuery(projectQuery(projectId));
	if (project.data === undefined) return null;
	return (
		<>
			<Link
				to="/p/$projectId"
				params={{ projectId }}
				className="max-w-1/3 shrink-0 truncate text-sm text-muted-foreground hover:text-foreground hover:underline @max-xs:max-w-1/4"
				title={project.data.name}
			>
				{project.data.name}
			</Link>
			<ChevronRight
				aria-hidden
				className="size-4 shrink-0 text-muted-foreground"
			/>
		</>
	);
}

// The search a conversation was opened from, with a button that drops it
// (`hit` and `q`) from the URL.
function SearchChip({
	query,
	onClear,
}: {
	query: string;
	onClear: () => void;
}) {
	return (
		<div className="flex w-fit max-w-full items-center gap-1 rounded-md border bg-muted py-0.5 pr-0.5 pl-2 text-xs text-muted-foreground">
			<Search className="size-3 shrink-0" />
			<span className="truncate">Search: {query}</span>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="Clear search"
				title="Clear search"
				onClick={onClear}
			>
				<X />
			</Button>
		</div>
	);
}

// The link to the conversation's generations: an icon where the header has no
// room for its label.
function GenerationsLink({ conversationId }: { conversationId: string }) {
	const label = useRef<HTMLSpanElement>(null);
	return (
		<IconTooltip
			label="Generations"
			needed={() =>
				label.current !== null &&
				getComputedStyle(label.current).position === "absolute"
			}
		>
			<Button
				asChild
				variant="ghost"
				size="sm"
				className="shrink-0 @max-md:px-1.5"
			>
				<Link to="/generations" search={{ conversationId }}>
					<Activity className="size-4 @md:size-3.5" />
					<span ref={label} className="@max-md:sr-only">
						Generations
					</span>
				</Link>
			</Button>
		</IconTooltip>
	);
}

export function ConversationPage({
	conversationId,
	messageId,
	asideId,
	hitId,
	searchQuery,
}: {
	conversationId: string;
	messageId: string | undefined;
	asideId?: string;
	// From the search page: the message to scroll to and the terms to
	// highlight.
	hitId?: string;
	searchQuery?: string;
}) {
	const [detailsId, setDetailsId] = useState<string | null>(null);

	const chat = useConversationChat(conversationId, { messageId, asideId });
	const { conversation, main, pane } = chat;
	const loaded = conversation.data !== undefined;
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	const mainColumn = useRef<HTMLElement>(null);
	const mainHeader = useRef<HTMLElement>(null);
	const headerHeight = useHeightProperty("--thread-header-height");
	const headerRef = useCallback(
		(element: HTMLElement | null) => {
			mainHeader.current = element;
			return headerHeight(element);
		},
		[headerHeight],
	);
	const restore = useThreadScrollRestoration(conversationId, mainColumn);
	const end = useScrollToEnd(
		main.path.length,
		main.leafLive?.content,
		main.generatingId !== null,
		restore,
	);
	useScrollToHit(hitId, loaded);
	useSearchHighlight(searchQuery);
	const navigate = useNavigate();
	const composer = useHeightProperty("--composer-height");
	const wide = useMediaQuery(WIDE_LAYOUT_QUERY);
	// Beside the main thread on wide screens (kept across pages), in a sheet
	// on narrow ones and while an aside takes the column's place.
	const [tocShown, setTocShown] = useState(readTocShown);
	const tocSheetMode = !wide ? "narrow" : pane !== null ? "aside" : null;
	// The mode the sheet was opened in: it closes when the mode changes.
	const [tocSheetIn, setTocSheetIn] = useState<typeof tocSheetMode>(null);
	if (tocSheetIn !== null && tocSheetIn !== tocSheetMode) setTocSheetIn(null);
	const tocSheetOpen = tocSheetIn !== null && tocSheetIn === tocSheetMode;
	const tocInline = tocSheetMode === null && tocShown;
	const tocJumped = useRef(false);
	const toc = useConversationToc({
		thread: mainColumn,
		header: mainHeader,
		messages: main.path,
		enabled: loaded && (tocInline || tocSheetOpen),
		release: end.release,
	});
	// Until it is loaded, the `Page` shown instead sets the title.
	useDocumentTitle(conversation.data && (conversation.data.title ?? UNTITLED));

	if (conversation.isPending) {
		return (
			<Page title="Loading...">
				<Placeholder>Loading the conversation...</Placeholder>
			</Page>
		);
	}
	if (conversation.data === undefined) {
		return (
			<Page title="Conversation">
				<Placeholder>
					{conversation.error.status === 404
						? "This conversation does not exist."
						: `Failed to load the conversation: ${conversation.error.message}`}
				</Placeholder>
			</Page>
		);
	}

	// Scrolls the main thread to a message shown on it.
	const showOnMain = (id: string) => {
		if (!main.path.some((message) => message.id === id)) return;
		const articles =
			mainColumn.current?.querySelectorAll<HTMLElement>("[data-message-id]") ??
			[];
		const article = [...articles].find((a) => a.dataset.messageId === id);
		if (article === undefined) return;
		end.release();
		article.scrollIntoView({ block: "start", behavior: "smooth" });
	};

	const toggleToc = () => {
		if (tocSheetMode === null) {
			setTocShown(!tocShown);
			writeTocShown(!tocShown);
		} else {
			setTocSheetIn(tocSheetOpen ? null : tocSheetMode);
		}
	};

	const clearSearch = () =>
		void navigate({
			to: "/c/$conversationId",
			params: { conversationId },
			search: withoutSearchHit,
			replace: true,
		});

	const shared = {
		submitKey,
		liveOf: chat.liveOf,
		parentOf: chat.parentOf,
		asideGroupsOf: chat.asideGroupsOf,
		onShowAside: chat.showAside,
		onShowDetails: setDetailsId,
	};

	return (
		<AsideOpenerContext value={chat.openAside}>
			<div className="flex h-full flex-col">
				<RefetchNotice
					name="conversation"
					error={conversation.error}
					className="mx-6 mt-3"
				/>
				<div className="flex min-h-0 flex-1">
					<section
						ref={mainColumn}
						aria-label="Main thread"
						className="min-w-0 flex-1 overflow-y-auto"
					>
						<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
							{/* Where the thread is narrow, the search goes to a line of its
							    own, to leave the first one to the title. */}
							<header
								ref={headerRef}
								className="@container sticky top-0 z-10 bg-background px-6 pt-6 pb-3"
							>
								<div className="flex items-center gap-4 @max-2xl:flex-wrap @max-2xl:gap-y-2 @max-md:gap-x-2">
									<div className="flex min-w-0 flex-1 items-center gap-2 @max-md:gap-1">
										{conversation.data.projectId !== null && (
											<ProjectCrumb projectId={conversation.data.projectId} />
										)}
										<h1 className="min-w-0 flex-1 truncate text-xl font-semibold">
											{conversation.data.title ?? UNTITLED}
										</h1>
									</div>
									{searchQuery !== undefined && (
										<div className="max-w-1/3 min-w-0 @max-2xl:order-last @max-2xl:max-w-full @max-2xl:basis-full">
											<SearchChip query={searchQuery} onClear={clearSearch} />
										</div>
									)}
									<IconTooltip label="Table of contents">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label="Table of contents"
											aria-pressed={
												tocSheetMode === null ? tocShown : tocSheetOpen
											}
											onClick={toggleToc}
										>
											<ListTree />
										</Button>
									</IconTooltip>
									<GenerationsLink conversationId={conversationId} />
								</div>
							</header>
							<div className="flex flex-1 flex-col gap-6 px-6 pb-6">
								<ThreadMessages thread={main} {...shared} />
								<div ref={end.ref} />
							</div>
							<div
								ref={composer}
								className="sticky bottom-0 z-10 bg-background px-6 pb-6"
							>
								<ThreadComposer
									thread={main}
									submitKey={submitKey}
									autoFocus
									draftKey={conversationDraftKey(conversationId)}
								/>
							</div>
						</div>
					</section>
					{tocInline && (
						<ConversationToc
							items={toc.items}
							activeKey={toc.activeKey}
							onSelect={toc.jump}
							className="w-64 shrink-0 border-l"
						/>
					)}
					{tocSheetMode !== null && (
						<Sheet
							open={tocSheetOpen}
							onOpenChange={(open) => setTocSheetIn(open ? tocSheetMode : null)}
						>
							<SheetContent
								aria-describedby={undefined}
								className="gap-0 p-0"
								// The button's tooltip would cover the place jumped to.
								onCloseAutoFocus={(event) => {
									if (tocJumped.current) event.preventDefault();
									tocJumped.current = false;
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
										tocJumped.current = true;
										setTocSheetIn(null);
									}}
									className="min-h-0 flex-1"
								/>
							</SheetContent>
						</Sheet>
					)}
					{pane !== null && (
						<AsideInputProvider conversationId={conversationId} pane={pane}>
							<AsideFrame wide={wide} onClose={chat.closeAside}>
								<AsidePane
									pane={pane}
									{...shared}
									onShowSource={showOnMain}
									onClose={chat.closeAside}
								/>
							</AsideFrame>
						</AsideInputProvider>
					)}
					<SelectionAsk />
					{detailsId !== null && (
						<Suspense fallback={null}>
							<LazyGenerationDetailsSheet
								generationId={detailsId}
								onOpenChange={(open) => {
									if (!open) setDetailsId(null);
								}}
							/>
						</Suspense>
					)}
				</div>
			</div>
		</AsideOpenerContext>
	);
}
