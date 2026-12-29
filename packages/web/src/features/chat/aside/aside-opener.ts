import { createContext, useContext } from "react";

// Starts a new aside about `quote` in the reply `sourceId` (provided by the
// conversation page).
export type AsideOpener = (sourceId: string, quote: string) => void;

export const AsideOpenerContext = createContext<AsideOpener | null>(null);

export function useAsideOpener(): AsideOpener | null {
	return useContext(AsideOpenerContext);
}
