type TreeNode = { id: string; parentId: string | null; createdAt: number };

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

function latestLeafUnder<T extends TreeNode>(
	start: T,
	children: Map<string | null, T[]>,
): T {
	let latest: T | undefined;
	const stack = [start];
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
	return latest ?? start;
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

// The active leaf to set when switching to `siblingId`: the newest leaf in
// its subtree (the sibling itself when it has no children).
export function leafAfterSwitch<T extends TreeNode>(
	messages: readonly T[],
	siblingId: string,
): string | undefined {
	const sibling = messages.find((m) => m.id === siblingId);
	if (sibling === undefined) return undefined;
	return latestLeafUnder(sibling, childrenIndex(messages)).id;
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
// leaf, then to the newest leaf of the conversation.
export function visiblePath<T extends TreeNode>(
	messages: readonly T[],
	activeLeafId: string | null,
	focusId?: string,
): T[] {
	const byId = new Map(messages.map((m) => [m.id, m]));
	const children = childrenIndex(messages);
	const focus = focusId === undefined ? undefined : byId.get(focusId);
	if (focus !== undefined) {
		return pathToRoot(latestLeafUnder(focus, children), byId);
	}
	const active = activeLeafId === null ? undefined : byId.get(activeLeafId);
	if (active !== undefined) return pathToRoot(active, byId);
	let newest: T | undefined;
	for (const message of messages) {
		const kids = children.get(message.id);
		if (kids !== undefined && kids.length > 0) continue;
		if (newest === undefined || isNewer(message, newest)) newest = message;
	}
	return newest === undefined ? [] : pathToRoot(newest, byId);
}
