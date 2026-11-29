export type ModelOption = { id: string; displayName?: string };

export type ModelGroup<T extends ModelOption> = {
	// The part of the ids before the first `/`; undefined for ids without one.
	heading: string | undefined;
	models: T[];
};

function normalize(text: string): string {
	return text.trim().toLowerCase();
}

// The display name worth showing next to the id: none when it only repeats
// the id (ignoring case and surrounding whitespace).
export function modelLabel(model: ModelOption): string | undefined {
	const name = model.displayName?.trim();
	if (name === undefined || name === "") return undefined;
	return normalize(name) === normalize(model.id) ? undefined : name;
}

// Keeps the models whose id or display name contains every
// whitespace-separated word of `query`, case-insensitively, in their order.
export function filterModels<T extends ModelOption>(
	models: readonly T[],
	query: string,
): T[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return [...models];
	return models.filter((model) => {
		const id = model.id.toLowerCase();
		const name = model.displayName?.toLowerCase() ?? "";
		return words.every((word) => id.includes(word) || name.includes(word));
	});
}

// Groups the models by the part of the id before the first `/`, in the order
// each group first appears.
export function groupModels<T extends ModelOption>(
	models: readonly T[],
): ModelGroup<T>[] {
	const groups = new Map<string | undefined, ModelGroup<T>>();
	for (const model of models) {
		const slash = model.id.indexOf("/");
		const heading = slash > 0 ? model.id.slice(0, slash) : undefined;
		let group = groups.get(heading);
		if (group === undefined) {
			group = { heading, models: [] };
			groups.set(heading, group);
		}
		group.models.push(model);
	}
	return [...groups.values()];
}
