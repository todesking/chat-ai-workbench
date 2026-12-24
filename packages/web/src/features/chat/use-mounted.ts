import { type RefObject, useLayoutEffect, useRef } from "react";

// Whether the component is still mounted, for callbacks that run later (a
// mutation's `onSuccess` is called even after its component has unmounted).
export function useMounted(): RefObject<boolean> {
	const mounted = useRef(false);
	useLayoutEffect(() => {
		// Set here and not at first, as StrictMode runs effects twice.
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	return mounted;
}
