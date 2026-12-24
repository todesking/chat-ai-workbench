import type { GenerationEvent } from "@caw/shared";
import {
	type Dispatch,
	type SetStateAction,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	applyGenerationEvent,
	initialLiveGeneration,
	type LiveGeneration,
} from "../../lib/generation-events.ts";
import {
	type GenerationStreamEnd,
	subscribeGeneration,
} from "../../lib/generation-stream.ts";

export type GenerationEndHandler = (
	generationId: string,
	reason: GenerationStreamEnd,
	lastEvent: GenerationEvent | undefined,
) => void;

export const RESUBSCRIBE_INITIAL_DELAY_MS = 1000;
export const RESUBSCRIBE_MAX_DELAY_MS = 30_000;

type LiveState = Record<string, LiveGeneration>;

type GenerationStreams = {
	sync: (wanted: ReadonlySet<string>) => void;
	dispose: () => void;
};

function createGenerationStreams(
	setLive: Dispatch<SetStateAction<LiveState>>,
	onEnd: GenerationEndHandler,
): GenerationStreams {
	let wanted: ReadonlySet<string> = new Set();
	const subscriptions = new Map<string, () => void>();
	const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const retryDelays = new Map<string, number>();

	const scheduleResubscribe = (id: string) => {
		const delay = retryDelays.get(id) ?? RESUBSCRIBE_INITIAL_DELAY_MS;
		retryDelays.set(id, Math.min(delay * 2, RESUBSCRIBE_MAX_DELAY_MS));
		retryTimers.set(
			id,
			setTimeout(() => {
				retryTimers.delete(id);
				if (!wanted.has(id) || subscriptions.has(id)) return;
				// A new EventSource has no Last-Event-ID, so the server replays the
				// retained events from the start.
				setLive((prev) => {
					const { [id]: _, ...rest } = prev;
					return rest;
				});
				subscribe(id);
			}, delay),
		);
	};

	const subscribe = (id: string) => {
		let lastEvent: GenerationEvent | undefined;
		const unsubscribe = subscribeGeneration(id, {
			onEvent: (event) => {
				lastEvent = event;
				retryDelays.delete(id);
				setLive((prev) => ({
					...prev,
					[id]: applyGenerationEvent(
						prev[id] ?? initialLiveGeneration(),
						event,
					),
				}));
			},
			onEnd: (reason) => {
				if (reason === "failed" && subscriptions.get(id) === unsubscribe) {
					subscriptions.delete(id);
					scheduleResubscribe(id);
				}
				onEnd(id, reason, lastEvent);
			},
		});
		subscriptions.set(id, unsubscribe);
	};

	return {
		sync: (next) => {
			wanted = next;
			for (const [id, unsubscribe] of subscriptions) {
				if (wanted.has(id)) continue;
				unsubscribe();
				subscriptions.delete(id);
			}
			for (const [id, timer] of retryTimers) {
				if (wanted.has(id)) continue;
				clearTimeout(timer);
				retryTimers.delete(id);
			}
			for (const id of retryDelays.keys()) {
				if (!wanted.has(id)) retryDelays.delete(id);
			}
			for (const id of wanted) {
				if (subscriptions.has(id) || retryTimers.has(id)) continue;
				subscribe(id);
			}
		},
		dispose: () => {
			for (const unsubscribe of subscriptions.values()) unsubscribe();
			subscriptions.clear();
			for (const timer of retryTimers.values()) clearTimeout(timer);
			retryTimers.clear();
			retryDelays.clear();
			wanted = new Set();
		},
	};
}

// Keeps one subscription per generation id while it is listed and returns
// the live state built from the received events. A stream that fails is
// subscribed again after a growing delay while its id is still listed.
export function useGenerationStreams(
	generationIds: readonly string[],
	onEnd: GenerationEndHandler,
): Readonly<LiveState> {
	const [live, setLive] = useState<LiveState>({});
	const onEndRef = useRef(onEnd);
	// Before the effect that subscribes.
	useLayoutEffect(() => {
		onEndRef.current = onEnd;
	}, [onEnd]);
	const streams = useRef<GenerationStreams | null>(null);
	streams.current ??= createGenerationStreams(setLive, (...args) =>
		onEndRef.current(...args),
	);
	const key = [...new Set(generationIds)].sort().join("\n");

	useEffect(() => {
		streams.current?.sync(new Set(key === "" ? [] : key.split("\n")));
	}, [key]);

	useEffect(() => {
		const current = streams.current;
		return () => current?.dispose();
	}, []);

	return live;
}
