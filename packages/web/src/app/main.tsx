import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createQueryClient } from "../api/query-client.ts";
import { releaseScrollingForCaretKeys } from "../lib/caret-keys.ts";
import { holdColorSchemeWhileHidden } from "../lib/hold-color-scheme.ts";
import { stopComposingEscape } from "../lib/ime.ts";
import { createAppRouter } from "./router.tsx";
import "../index.css";

const root = document.getElementById("root");
if (!root) {
	throw new Error("Root element not found");
}

holdColorSchemeWhileHidden();
stopComposingEscape();
releaseScrollingForCaretKeys();

const queryClient = createQueryClient();
const router = createAppRouter(queryClient);

createRoot(root).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>,
);
