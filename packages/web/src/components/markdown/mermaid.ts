import type { ColorScheme } from "../../lib/use-color-scheme.ts";

const MAX_ERROR_CHARS = 200;

let nextId = 0;

type MermaidModule = typeof import("mermaid");

let loading: Promise<MermaidModule> | undefined;

// Mermaid is large, so it is loaded only when a diagram is first drawn.
function loadMermaid(): Promise<MermaidModule> {
	if (loading === undefined) {
		const promise = import("mermaid").then((module) => {
			module.default.initialize({
				startOnLoad: false,
				securityLevel: "strict",
				theme: "default",
			});
			return module;
		});
		// Try again on the next diagram after a failed chunk load.
		promise.catch(() => {
			if (loading === promise) loading = undefined;
		});
		loading = promise;
	}
	return loading;
}

function shortMessage(module: MermaidModule, error: unknown): string {
	const message =
		error instanceof module.MermaidError
			? error.shortMessage
			: error instanceof Error
				? (error.message.split(/\r?\n/)[0] ?? "")
				: String(error);
	return message.length > MAX_ERROR_CHARS
		? `${message.slice(0, MAX_ERROR_CHARS)}…`
		: message;
}

export class MermaidRenderError extends Error {}

// Draws a diagram as SVG markup, in the theme matching the app's colors.
// Throws `MermaidRenderError` with a short message when the diagram is invalid.
export async function renderMermaid(
	code: string,
	scheme: ColorScheme,
): Promise<string> {
	const module = await loadMermaid();
	nextId += 1;
	try {
		const { svg } = await module.default.render(`mermaid-${nextId}`, code, {
			config: { theme: scheme === "dark" ? "dark" : "default" },
		});
		return svg;
	} catch (error) {
		throw new MermaidRenderError(shortMessage(module, error));
	}
}
