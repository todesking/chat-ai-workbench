import type { MiddlewareHandler } from "hono";
import { ApiError, errorResponse } from "./errors.ts";

export type ProtectionOptions = {
	// The port the server listens on (resolved lazily for ephemeral ports).
	port: () => number;
	// Origins allowed in addition to the app's own (e.g. the Vite dev server).
	extraOrigins?: readonly string[];
};

export const VITE_DEV_ORIGINS = [
	"http://localhost:5173",
	"http://127.0.0.1:5173",
] as const;

// Guards the local API against DNS rebinding (Host) and cross-site requests
// (Origin). Requests without Origin (CLI tools) are allowed.
export function protection(options: ProtectionOptions): MiddlewareHandler {
	const extraOrigins = new Set(
		(options.extraOrigins ?? []).map((o) => o.toLowerCase()),
	);
	return async (c, next) => {
		const port = options.port();
		const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
		const host = (
			c.req.header("host") ?? new URL(c.req.url).host
		).toLowerCase();
		if (!hosts.includes(host)) {
			return errorResponse(
				c,
				new ApiError(403, "forbidden_host", `Host ${host} is not allowed`),
			);
		}
		const origin = c.req.header("origin");
		if (origin !== undefined) {
			const normalized = origin.toLowerCase();
			const allowed =
				hosts.some((h) => normalized === `http://${h}`) ||
				extraOrigins.has(normalized);
			if (!allowed) {
				return errorResponse(
					c,
					new ApiError(
						403,
						"forbidden_origin",
						`Origin ${origin} is not allowed`,
					),
				);
			}
		}
		await next();
	};
}
