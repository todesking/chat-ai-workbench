import { renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it } from "vitest";
import { useMounted } from "./use-mounted.ts";

it.each([
	["", undefined],
	[" in StrictMode", StrictMode],
])("tells whether the component is mounted%s", (_, wrapper) => {
	const { result, rerender, unmount } = renderHook(useMounted, { wrapper });
	expect(result.current.current).toBe(true);
	rerender();
	expect(result.current.current).toBe(true);
	unmount();
	expect(result.current.current).toBe(false);
});
