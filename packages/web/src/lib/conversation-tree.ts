type TreeNode = {
	id: string;
	parentId: string | null;
	createdAt: number;
	// Set on the root of an aside only.
	aside: { quote: string } | null;
};

// Same order as the server: created_at, then id (UUIDv7, monotonic).
function isNewer(a: TreeNode, b: TreeNode): boolean {
	if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
	return a.id > b.id;
}

function childrenIndex<T extends TreeNode>(messages: readonly T[]) {
	const children = new Map<string | null, T[]>();
	for (const message of messages) {
		const siblings = children.get(message.parentId);
		if (siblings === undefined) children.set(message.parentId, [message]);
		else siblings.push(message);
	}
	return children;
}

// Children without the aside roots: walking it from a message stays on the
// thread (the main thread or one aside) that the message belongs to.
function threadIndex<T extends TreeNode>(messages: readonly T[]) {
	return childrenIndex(messages.filter((m) => m.aside === null));
}

function latestLeafAmong<T extends TreeNode>(
	starts: readonly T[],
	children: Map<string | null, T[]>,
): T | undefined {
	let latest: T | undefined;
	const stack = [...starts];
	const seen = new Set<string>();
	while (stack.length > 0) {
		const node = stack.pop();
		if (node === undefined || seen.has(node.id)) continue;
		seen.add(node.id);
		const kids = children.get(node.id);
		if (kids === undefined || kids.length === 0) {
			if (latest === undefined || isNewer(node, latest)) latest = node;
		} else {
			stack.push(...kids);
		}
	}
	return latest;
}

// `children` must be a `threadIndex`, so that the search does not enter
// asides below `start`.
function latestLeafUnder<T extends TreeNode>(
	start: T,
	children: Map<string | null, T[]>,
): T {
	return latestLeafAmong([start], children) ?? start;
}

// Children of each message (`null` for the roots), oldest first.
export function childrenByParent<T extends TreeNode>(
	messages: readonly T[],
): Map<string | null, T[]> {
	const children = childrenIndex(messages);
	for (const siblings of children.values()) {
		siblings.sort((a, b) => (isNewer(a, b) ? 1 : isNewer(b, a) ? -1 : 0));
	}
	return children;
}

// The siblings of a message that the sibling switcher moves between, oldest
// first, from `childrenByParent`: an aside root's siblings are the aside
// roots under the same parent with the same quote, any other message's are
// the other messages under the same parent that are not aside roots.
export function siblingsOf<T extends TreeNode>(
	children: Map<string | null, T[]>,
	message: T,
): T[] {
	const all = children.get(message.parentId) ?? [];
	const { aside } = message;
	return aside === null
		? all.filter((m) => m.aside === null)
		: all.filter((m) => m.aside?.quote === aside.quote);
}

// The leaf to show when switching to `siblingId`: the newest leaf in its
// subtree (the sibling itself when it has no children), not entering the
// asides below it.
export function leafAfterSwitch<T extends TreeNode>(
	messages: readonly T[],
	siblingId: string,
): string | undefined {
	const sibling = messages.find((m) => m.id === siblingId);
	if (sibling === undefined) return undefined;
	return latestLeafUnder(sibling, threadIndex(messages)).id;
}

function pathToRoot<T extends TreeNode>(leaf: T, byId: Map<string, T>): T[] {
	const path: T[] = [];
	const seen = new Set<string>();
	let node: T | undefined = leaf;
	while (node !== undefined && !seen.has(node.id)) {
		seen.add(node.id);
		path.push(node);
		node = node.parentId === null ? undefined : byId.get(node.parentId);
	}
	return path.reverse();
}

// The messages to show, from the root to a leaf. With `focusId` (`?m=`), the
// branch through that message down to the newest leaf beneath it; otherwise
// the path ending at the active leaf. Unknown ids fall back to the active
// leaf, then to the newest leaf of the main thread. The search for the
// newest leaf stays on the thread of the message it starts from.
export function visiblePath<T extends TreeNode>(
	messages: readonly T[],
	activeLeafId: string | null,
	focusId?: string,
): T[] {
	const byId = new Map(messages.map((m) => [m.id, m]));
	const children = threadIndex(messages);
	const focus = focusId === undefined ? undefined : byId.get(focusId);
	if (focus !== undefined) {
		return pathToRoot(latestLeafUnder(focus, children), byId);
	}
	const active = activeLeafId === null ? undefined : byId.get(activeLeafId);
	if (active !== undefined) return pathToRoot(active, byId);
	const newest = latestLeafAmong(children.get(null) ?? [], children);
	return newest === undefined ? [] : pathToRoot(newest, byId);
}

// The innermost aside root among the message and its ancestors; undefined
// for a message on the main thread.
export function asideRootOf<T extends TreeNode>(
	byId: ReadonlyMap<string, T>,
	messageId: string,
): T | undefined {
	const seen = new Set<string>();
	let node = byId.get(messageId);
	while (node !== undefined && !seen.has(node.id)) {
		if (node.aside !== null) return node;
		seen.add(node.id);
		node = node.parentId === null ? undefined : byId.get(node.parentId);
	}
	return undefined;
}

export function isInAside<T extends TreeNode>(
	byId: ReadonlyMap<string, T>,
	messageId: string,
): boolean {
	return asideRootOf(byId, messageId) !== undefined;
}

// The root of the aside that the message's innermost aside was opened from;
// undefined when that aside was opened from the main thread.
export function outerAsideRootOf<T extends TreeNode>(
	byId: ReadonlyMap<string, T>,
	messageId: string,
): T | undefined {
	const inner = asideRootOf(byId, messageId);
	if (inner?.parentId == null) return undefined;
	return asideRootOf(byId, inner.parentId);
}

export type AsideBranch<T> = {
	// The innermost aside root of the branch.
	root: T;
	// From the root down to the newest leaf under the focused message.
	path: T[];
};

// The branch of an aside shown in the aside pane (`?aside=`): through
// `focusId` down to the newest leaf beneath it, from the aside root. Undefined
// when the message does not exist or is not in an aside.
export function asideBranch<T extends TreeNode>(
	messages: readonly T[],
	focusId: string,
): AsideBranch<T> | undefined {
	const byId = new Map(messages.map((m) => [m.id, m]));
	const root = asideRootOf(byId, focusId);
	const focus = byId.get(focusId);
	if (root === undefined || focus === undefined) return undefined;
	const path = pathToRoot(latestLeafUnder(focus, threadIndex(messages)), byId);
	return { root, path: path.slice(path.indexOf(root)) };
}

export type AsideGroup = {
	quote: string;
	// The number of aside roots with this quote (the questions asked).
	count: number;
	// The newest leaf of all of them.
	latestLeafId: string;
	// The newest aside root with this quote (when it was last asked about).
	newestRoot: { id: string; createdAt: number };
};

// Orders groups by their newest root, oldest first.
export function compareAskedAt(a: AsideGroup, b: AsideGroup): number {
	if (a.newestRoot.createdAt !== b.newestRoot.createdAt) {
		return a.newestRoot.createdAt - b.newestRoot.createdAt;
	}
	return a.newestRoot.id < b.newestRoot.id
		? -1
		: a.newestRoot.id > b.newestRoot.id
			? 1
			: 0;
}

// The groups of aside roots among `siblings`, which are oldest first.
// `children` must be a `threadIndex`.
function groupByQuote<T extends TreeNode>(
	siblings: readonly T[],
	children: Map<string | null, T[]>,
): AsideGroup[] {
	const groups = new Map<string, { count: number; latest: T; newestRoot: T }>();
	for (const root of siblings) {
		if (root.aside === null) continue;
		const leaf = latestLeafUnder(root, children);
		const group = groups.get(root.aside.quote);
		if (group === undefined) {
			groups.set(root.aside.quote, {
				count: 1,
				latest: leaf,
				newestRoot: root,
			});
		} else {
			group.count += 1;
			if (isNewer(leaf, group.latest)) group.latest = leaf;
			if (isNewer(root, group.newestRoot)) group.newestRoot = root;
		}
	}
	return [...groups].map(([quote, { count, latest, newestRoot }]) => ({
		quote,
		count,
		latestLeafId: latest.id,
		newestRoot: { id: newestRoot.id, createdAt: newestRoot.createdAt },
	}));
}

// The asides opened from each reply that has any, one group per quote, in
// the order the quotes were first asked about.
export function asideGroupsByReply<T extends TreeNode>(
	messages: readonly T[],
): Map<string, AsideGroup[]> {
	const children = threadIndex(messages);
	const byReply = new Map<string, AsideGroup[]>();
	for (const [replyId, siblings] of childrenByParent(messages)) {
		if (replyId === null) continue;
		const groups = groupByQuote(siblings, children);
		if (groups.length > 0) byReply.set(replyId, groups);
	}
	return byReply;
}

// The groups of one reply.
export function asideGroups<T extends TreeNode>(
	messages: readonly T[],
	replyId: string,
): AsideGroup[] {
	return asideGroupsByReply(messages).get(replyId) ?? [];
}
