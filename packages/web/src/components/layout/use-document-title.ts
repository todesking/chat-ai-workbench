import { useEffect } from "react";
import { documentTitle } from "../../lib/document-title.ts";

// Shows the page title in the browser tab while mounted, and the app name
// alone after it unmounts. `undefined` leaves the tab title to other callers
// (e.g. a `Page` rendered while the data for the title is loading).
export function useDocumentTitle(title: string | undefined) {
	useEffect(() => {
		if (title === undefined) return;
		document.title = documentTitle(title);
		return () => {
			document.title = documentTitle();
		};
	}, [title]);
}
