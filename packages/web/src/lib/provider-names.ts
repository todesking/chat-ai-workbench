// What a page knows of the configured providers (as in `Provider`).
export type ProviderNameEntry = { id: string; name: string | null };

// A generation's provider snapshot, which may record the display name the
// provider had when the generation was created.
export type ProviderNameSnapshot = { name?: string | undefined };

// The name shown for provider `id`: its display name in the current
// configuration, else the one in the snapshot (for screens that have one),
// else the ID.
export function providerDisplayName(
	id: string,
	providers: readonly ProviderNameEntry[] | undefined,
	snapshot?: ProviderNameSnapshot,
): string {
	const current = providers?.find((provider) => provider.id === id);
	if (current !== undefined) return current.name ?? id;
	return snapshot?.name ?? id;
}

// The display name, followed by the ID when another configured provider is
// shown with the same name.
export function providerLabel(
	id: string,
	providers: readonly ProviderNameEntry[] | undefined,
	snapshot?: ProviderNameSnapshot,
): string {
	const name = providerDisplayName(id, providers, snapshot);
	if (name === id) return name;
	const shared = (providers ?? []).some(
		(provider) =>
			provider.id !== id &&
			providerDisplayName(provider.id, providers) === name,
	);
	return shared ? `${name} (${id})` : name;
}
