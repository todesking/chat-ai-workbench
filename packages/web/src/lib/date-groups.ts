export type DateGroup<T> = { label: string; items: T[] };

function startOfDay(date: Date, daysAgo = 0): number {
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate() - daysAgo,
	).getTime();
}

function labelFor(timestamp: number, now: Date): string {
	if (timestamp >= startOfDay(now)) return "Today";
	if (timestamp >= startOfDay(now, 1)) return "Yesterday";
	const date = new Date(timestamp);
	return date.toLocaleDateString(undefined, {
		year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
		month: "short",
		day: "numeric",
	});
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
