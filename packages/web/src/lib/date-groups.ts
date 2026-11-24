export type DateGroupLabel =
	| "Today"
	| "Yesterday"
	| "Previous 7 days"
	| "Older";

export type DateGroup<T> = { label: DateGroupLabel; items: T[] };

function startOfDay(date: Date, daysAgo = 0): number {
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate() - daysAgo,
	).getTime();
}

function labelFor(timestamp: number, now: Date): DateGroupLabel {
	const today = startOfDay(now);
	const yesterday = startOfDay(now, 1);
	const weekAgo = startOfDay(now, 7);
	if (timestamp >= today) return "Today";
	if (timestamp >= yesterday) return "Yesterday";
	if (timestamp >= weekAgo) return "Previous 7 days";
	return "Older";
}

// Groups items (already sorted newest first) by local calendar day.
export function groupByDate<T extends { updatedAt: number }>(
	items: readonly T[],
	now: Date,
): DateGroup<T>[] {
	const groups: DateGroup<T>[] = [];
	for (const item of items) {
		const label = labelFor(item.updatedAt, now);
		const group = groups.find((g) => g.label === label);
		if (group === undefined) groups.push({ label, items: [item] });
		else group.items.push(item);
	}
	return groups;
}

export function formatUpdatedAt(timestamp: number, now: Date): string {
	const date = new Date(timestamp);
	if (timestamp >= startOfDay(now)) {
		return date.toLocaleTimeString(undefined, {
			hour: "2-digit",
			minute: "2-digit",
		});
	}
	return date.toLocaleDateString(undefined, {
		year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
		month: "short",
		day: "numeric",
	});
}
