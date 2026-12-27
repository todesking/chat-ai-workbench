import {
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { Message } from "../../api/types.ts";
import { CITATION_ATTRIBUTE } from "../../components/markdown/citations.ts";
import {
	buildToc,
	flattenToc,
	type TocHeading,
	type TocItem,
	type TocMessage,
	type TocTarget,
	tocKey,
} from "./conversation-toc.ts";
import { siblingsOf } from "./conversation-tree.ts";
import { messageArticles } from "./message-elements.ts";
import { messageText } from "./message-text.ts";

// The headings of a reply's text, as opposed to those of its reasoning and
// tool results (which are not in its text elements).
const REPLY_HEADING_SELECTOR =
	"[data-message-text] :is(h1, h2, h3, h4, h5, h6)";

// How far below the thread's sticky header an entry's target is placed, and
// how far below it a target still counts as being read.
const TARGET_GAP_PX = 12;

type Collected = {
	headings: Map<string, TocHeading[]>;
	elements: Map<string, HTMLElement>;
	signature: string;
};

// The text a heading shows: math as rendered, not its MathML annotation, and
// without its citations.
function headingText(heading: HTMLElement): string {
	const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
	let text = "";
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (
			node.parentElement?.closest(`.katex-mathml, [${CITATION_ATTRIBUTE}]`) ==
			null
		) {
			text += node.nodeValue ?? "";
		}
	}
	return text.replace(/\s+/g, " ").trim();
}

function collect(thread: HTMLElement): Collected {
	const headings = new Map<string, TocHeading[]>();
	const elements = new Map<string, HTMLElement>();
	const parts: string[] = [];
	for (const article of messageArticles(thread)) {
		const messageId = article.dataset.messageId;
		if (messageId === undefined) continue;
		elements.set(tocKey({ messageId }), article);
		if (article.dataset.messageRole !== "assistant") continue;
		const list: TocHeading[] = [];
		article
			.querySelectorAll<HTMLElement>(REPLY_HEADING_SELECTOR)
			.forEach((element, index) => {
				const heading = {
					level: Number(element.tagName.slice(1)),
					text: headingText(element),
				};
				list.push(heading);
				elements.set(tocKey({ messageId, heading: index }), element);
				parts.push(`${messageId}\t${heading.level}\t${heading.text}`);
			});
		headings.set(messageId, list);
	}
	return { headings, elements, signature: parts.join("\n") };
}

// The table of contents of the main thread (`thread`, its scrolling
// element, with its sticky `header`) showing `messages`, while `enabled`
// (`children`: `childrenByParent` of all the conversation's messages): the
// entries (headings read from the rendered replies again whenever the
// thread's DOM changes), the entry being read (the last one whose target is
// above the top of the thread's view, below the header; else the first)
// and `jump`, which scrolls the thread to an entry's target after calling
// `release` (to stop the thread from following its end).
export function useConversationToc({
	thread,
	header,
	messages,
	children,
	enabled,
	release,
}: {
	thread: RefObject<HTMLElement | null>;
	header: RefObject<HTMLElement | null>;
	messages: readonly Message[];
	children: Map<string | null, Message[]>;
	enabled: boolean;
	release: () => void;
}): {
	items: TocItem[];
	activeKey: string | undefined;
	jump: (target: TocTarget) => void;
} {
	const [headings, setHeadings] = useState<Map<string, TocHeading[]>>(
		() => new Map(),
	);
	const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
	const elements = useRef(new Map<string, HTMLElement>());
	const signature = useRef<string | undefined>(undefined);

	const items = useMemo(() => {
		const toc: TocMessage[] = messages.map((message) =>
			message.role === "user"
				? { id: message.id, role: "user", text: messageText(message.content) }
				: {
						id: message.id,
						role: "assistant",
						headings: headings.get(message.id) ?? [],
						// A user message can be a sibling of a reply in imported trees.
						versions: siblingsOf(children, message).filter(
							(sibling) => sibling.role === "assistant",
						).length,
					},
		);
		return buildToc(toc);
	}, [messages, children, headings]);
	const flat = useRef<TocItem[]>([]);
	// Before the effects that call `updateActive`.
	useLayoutEffect(() => {
		flat.current = flattenToc(items);
	}, [items]);

	const viewTop = useCallback(
		(root: HTMLElement) => {
			const bottom = header.current?.getBoundingClientRect().bottom;
			return bottom ?? root.getBoundingClientRect().top;
		},
		[header],
	);

	const updateActive = useCallback(() => {
		const root = thread.current;
		if (root === null) return;
		const threshold = viewTop(root) + TARGET_GAP_PX + 1;
		let active = flat.current[0]?.key;
		for (const item of flat.current) {
			const element = elements.current.get(item.key);
			if (element === undefined) continue;
			if (element.getBoundingClientRect().top > threshold) break;
			active = item.key;
		}
		setActiveKey(active);
	}, [thread, viewTop]);

	const refresh = useCallback(() => {
		const root = thread.current;
		if (root === null) return;
		const collected = collect(root);
		elements.current = collected.elements;
		if (collected.signature !== signature.current) {
			signature.current = collected.signature;
			setHeadings(collected.headings);
		}
	}, [thread]);

	useEffect(() => {
		const root = thread.current;
		if (!enabled || root === null) return;
		let changed = 0;
		let scrolled = 0;
		refresh();
		const observer = new MutationObserver(() => {
			if (changed !== 0) return;
			changed = requestAnimationFrame(() => {
				changed = 0;
				refresh();
				updateActive();
			});
		});
		observer.observe(root, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		const onScroll = () => {
			if (scrolled !== 0) return;
			scrolled = requestAnimationFrame(() => {
				scrolled = 0;
				updateActive();
			});
		};
		root.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			observer.disconnect();
			root.removeEventListener("scroll", onScroll);
			cancelAnimationFrame(changed);
			cancelAnimationFrame(scrolled);
		};
	}, [enabled, thread, refresh, updateActive]);

	// The entries change with the messages and the collected headings.
	// biome-ignore lint/correctness/useExhaustiveDependencies: items only triggers the update
	useEffect(() => {
		if (enabled) updateActive();
	}, [enabled, items, updateActive]);

	const jump = useCallback(
		(target: TocTarget) => {
			const root = thread.current;
			if (root === null) return;
			const key = tocKey(target);
			if (!elements.current.get(key)?.isConnected) refresh();
			const element = elements.current.get(key);
			if (element === undefined) return;
			release();
			const delta =
				element.getBoundingClientRect().top - viewTop(root) - TARGET_GAP_PX;
			root.scrollTop += delta;
			updateActive();
		},
		[thread, refresh, release, viewTop, updateActive],
	);

	return { items, activeKey, jump };
}
