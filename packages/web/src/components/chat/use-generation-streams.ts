import { useEffect, useRef, useState } from "react";
import {
	applyGenerationEvent,
	type GenerationEvent,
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

// Keeps one subscription per generation id while it is listed and returns
// the live state built from the received events.
export function useGenerationStreams(
	generationIds: readonly string[],
	onEnd: GenerationEndHandler,
): Readonly<Record<string, LiveGeneration>> {
	const [live, setLive] = useState<Record<string, LiveGeneration>>({});
	const subscriptions = useRef(new Map<string, () => void>());
	const onEndRef = useRef(onEnd);
	onEndRef.current = onEnd;
	const key = [...new Set(generationIds)].sort().join("\n");

	useEffect(() => {
		const wanted = new Set(key === "" ? [] : key.split("\n"));
		const current = subscriptions.current;
		for (const [id, unsubscribe] of current) {
			if (wanted.has(id)) continue;
			unsubscribe();
			current.delete(id);
		}
		for (const id of wanted) {
			if (current.has(id)) continue;
			let lastEvent: GenerationEvent | undefined;
			current.set(
				id,
				subscribeGeneration(id, {
					onEvent: (event) => {
						lastEvent = event;
						setLive((prev) => ({
							...prev,
							[id]: applyGenerationEvent(
								prev[id] ?? initialLiveGeneration(),
								event,
							),
						}));
					},
					onEnd: (reason) => onEndRef.current(id, reason, lastEvent),
				}),
			);
		}
	}, [key]);

	useEffect(() => {
		const current = subscriptions.current;
		return () => {
			for (const unsubscribe of current.values()) unsubscribe();
			current.clear();
		};
	}, []);

	return live;
}
