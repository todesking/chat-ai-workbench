import {
	deepEqual,
	type ShouldBlockFn,
	useBlocker,
} from "@tanstack/react-router";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";

export type Navigation = Parameters<ShouldBlockFn>[0];

export type Changes = {
	unsaved: boolean;
	// The changes can no longer be discarded, unless saving them fails.
	saving?: boolean;
	// What was changed, as in "this document".
	target: string;
	// Called when the user discards the changes, for those that outlive the fields.
	onDiscard?: () => void;
	// Whether a navigation loses the changes; by default, any to another place.
	isLostBy?: (navigation: Navigation) => boolean;
};

// Stands for the changes of one component, to ask about them.
export type UnsavedChanges = { readonly current: Changes };

type Entry = { current: Changes };

// A question asked without a navigation.
type Closing = {
	entries: readonly UnsavedChanges[];
	resolve: (discard: boolean) => void;
};

type State = {
	unsaved: readonly UnsavedChanges[];
	closing: Closing | null;
};

// Whether another page is shown, and not only the search of the URL changes.
export function toAnotherPage({ current, next }: Navigation): boolean {
	return current.pathname !== next.pathname;
}

function toAnotherPlace(navigation: Navigation): boolean {
	const { current, next } = navigation;
	return toAnotherPage(navigation) || !deepEqual(current.search, next.search);
}

function isLostBy(entry: UnsavedChanges, navigation: Navigation): boolean {
	return (entry.current.isLostBy ?? toAnotherPlace)(navigation);
}

function createStore() {
	const entries = new Set<UnsavedChanges>();
	const listeners = new Set<() => void>();
	let state: State = { unsaved: [], closing: null };
	// What the navigation being asked about was stopped for.
	let stoppedFor: readonly UnsavedChanges[] = [];
	// Discarded for a navigation, which may take a while to load the next page
	// and so to take them away.
	const discarded = new WeakSet<UnsavedChanges>();

	const update = (closing = state.closing) => {
		state = {
			unsaved: [...entries].filter((entry) => entry.current.unsaved),
			closing,
		};
		for (const listener of listeners) listener();
	};

	return {
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getState: () => state,
		register: (entry: UnsavedChanges) => {
			entries.add(entry);
			update();
			return () => {
				entries.delete(entry);
				update();
			};
		},
		set: (entry: Entry, changes: Changes) => {
			const { unsaved, saving, target } = entry.current;
			entry.current = changes;
			if (!changes.unsaved) discarded.delete(entry);
			if (
				unsaved !== changes.unsaved ||
				saving !== changes.saving ||
				target !== changes.target
			) {
				update();
			}
		},
		stops: (navigation: Navigation) => {
			const lost = state.unsaved.filter((entry) => isLostBy(entry, navigation));
			if (lost.length === 0) return false;
			stoppedFor = lost;
			return true;
		},
		hasUnsaved: () => state.unsaved.length > 0,
		// To be asked once nothing asked about is unsaved: false when a part was
		// taken away without an answer, as its changes may be kept elsewhere.
		mayGoOn: (closing: Closing | null) =>
			(closing?.entries ?? stoppedFor).every(
				(entry) => entries.has(entry) || discarded.has(entry),
			),
		discard: (asked: readonly UnsavedChanges[]) => {
			for (const entry of asked) {
				discarded.add(entry);
				entry.current.onDiscard?.();
			}
		},
		confirmDiscard: (asked: readonly (UnsavedChanges | null)[]) => {
			const lost = state.unsaved.filter((entry) => asked.includes(entry));
			if (lost.length === 0) return Promise.resolve(true);
			state.closing?.resolve(false);
			return new Promise<boolean>((resolve) => {
				update({ entries: lost, resolve });
			});
		},
		answer: (discard: boolean) => {
			const { closing } = state;
			if (closing === null) return;
			update(null);
			closing.resolve(discard);
		},
	};
}

type Store = ReturnType<typeof createStore>;

const StoreContext = createContext<Store | null>(null);

function useStore(): Store {
	const store = useContext(StoreContext);
	if (store === null) throw new Error("No UnsavedChangesProvider");
	return store;
}

const targets = new Intl.ListFormat("en");

function listTargets(entries: readonly UnsavedChanges[]): string {
	return targets.format(entries.map((entry) => entry.current.target));
}

function describe(entries: readonly UnsavedChanges[]): string {
	const saving = entries.filter((entry) => entry.current.saving);
	const waiting = entries.filter((entry) => !entry.current.saving);
	if (saving.length === 0) {
		return `Your changes to ${listTargets(waiting)} have not been saved.`;
	}
	const stillSaving = `Your changes to ${listTargets(saving)} are still being saved`;
	return waiting.length === 0
		? `${stillSaving}.`
		: `${stillSaving}, and those to ${listTargets(waiting)} have not been saved.`;
}

function UnsavedChangesQuestion({ store }: { store: Store }) {
	const { unsaved, closing } = useSyncExternalStore(
		store.subscribe,
		store.getState,
	);
	const blocker = useBlocker({
		shouldBlockFn: store.stops,
		enableBeforeUnload: store.hasUnsaved,
		// A blocker makes every navigation of the app asynchronous.
		disabled: unsaved.length === 0,
		withResolver: true,
	});
	const blocked = blocker.status === "blocked";
	// A navigation, such as the browser's back button, may come while another
	// question is open; its answer is the answer to both.
	const asked = blocked
		? unsaved.filter((entry) => isLostBy(entry, blocker))
		: unsaved.filter((entry) => closing?.entries.includes(entry));

	const answer = (discard: boolean) => {
		if (blocked) {
			if (discard) blocker.proceed();
			else blocker.reset();
		}
		store.answer(discard && !blocked);
	};

	const settled = (blocked || closing !== null) && asked.length === 0;
	useEffect(() => {
		if (settled) answer(store.mayGoOn(blocked ? null : closing));
	});

	if (asked.length === 0) return null;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) answer(false);
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Discard unsaved changes?</DialogTitle>
					<DialogDescription>{describe(asked)}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={() => answer(false)}>
						Keep editing
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={asked.some((entry) => entry.current.saving)}
						onClick={() => {
							store.discard(asked);
							answer(true);
						}}
					>
						Discard changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// Asks before unsaved changes are lost: once, however many there are. Goes
// around the whole app, and must be the only one to block navigations.
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
	const [store] = useState(createStore);
	return (
		<StoreContext value={store}>
			{children}
			<UnsavedChangesQuestion store={store} />
		</StoreContext>
	);
}

// Tells of changes that a navigation would lose, as long as the component is
// mounted. The result stands for them in `useConfirmDiscard`; `ref` has it
// meanwhile, for a component further up.
export function useUnsavedChanges(
	changes: Changes,
	ref?: RefObject<UnsavedChanges | null>,
): UnsavedChanges {
	const store = useStore();
	const [entry] = useState<Entry>(() => ({ current: changes }));
	useLayoutEffect(() => store.register(entry), [store, entry]);
	useLayoutEffect(() => store.set(entry, changes));
	useLayoutEffect(() => {
		if (ref === undefined) return;
		ref.current = entry;
		return () => {
			ref.current = null;
		};
	}, [ref, entry]);
	return entry;
}

// Gives a function to call before changes are lost without a navigation, as by
// closing a dialog. It asks about those unsaved, if any, and resolves with
// whether to go on. Null stands for a component that is not mounted.
export function useConfirmDiscard(): (
	changes: readonly (UnsavedChanges | null)[],
) => Promise<boolean> {
	return useStore().confirmDiscard;
}
