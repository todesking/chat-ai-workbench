// How far from the very end a thread may be and still count as at its end
// (sub-pixel layout, a nudge of the wheel).
const END_SLACK_PX = 4;

// Where a thread was scrolled to: at its end, or with a message at a
// distance from the top of its scrolling element. A message rather than a
// scroll offset, as the content above it may be laid out again at another
// height (Markdown loaded lazily, code highlighting, math, diagrams).
export type ThreadPosition =
	| { atEnd: true }
	| { atEnd: false; messageId: string; offset: number };

export function isAtEnd(scroller: HTMLElement): boolean {
	return (
		scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <=
		END_SLACK_PX
	);
}

function messageArticles(scroller: HTMLElement): HTMLElement[] {
	return [
		...scroller.querySelectorAll<HTMLElement>("article[data-message-id]"),
	];
}

// The position of `scroller`: the first message reaching below its top edge
// and how far its top is from that edge.
export function readThreadPosition(scroller: HTMLElement): ThreadPosition {
	if (isAtEnd(scroller)) return { atEnd: true };
	const top = scroller.getBoundingClientRect().top;
	for (const article of messageArticles(scroller)) {
		const rect = article.getBoundingClientRect();
		const messageId = article.dataset.messageId;
		if (rect.bottom > top && messageId !== undefined) {
			return { atEnd: false, messageId, offset: rect.top - top };
		}
	}
	return { atEnd: true };
}

// Scrolls `scroller` so that the message is `offset` from its top edge
// again; false when the message is not in it.
export function placeMessage(
	scroller: HTMLElement,
	messageId: string,
	offset: number,
): boolean {
	const article = messageArticles(scroller).find(
		(element) => element.dataset.messageId === messageId,
	);
	if (article === undefined) return false;
	const delta =
		article.getBoundingClientRect().top -
		scroller.getBoundingClientRect().top -
		offset;
	if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
	return true;
}
