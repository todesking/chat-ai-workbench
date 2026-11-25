import type { ProxyOptions } from "vite";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

// True when a request comes from a page served by this dev server itself:
// the Origin matches the Host the browser used, and that Host is local
// (a rebound foreign hostname would also look same-origin).
export function isLocalSameOrigin(
	origin: string | undefined,
	host: string | undefined,
): boolean {
	if (origin === undefined || host === undefined) return false;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	return url.host === host.toLowerCase() && LOCAL_HOSTNAMES.has(url.hostname);
}

// Proxies the API and presents same-origin requests to it as coming from the
// API server's own origin, so it works whatever port Vite ends up on. Other
// origins are forwarded unchanged and rejected by the API server.
export function apiProxy(target: string): ProxyOptions {
	const targetOrigin = new URL(target).origin;
	return {
		target,
		changeOrigin: true,
		configure(proxy) {
			proxy.on("proxyReq", (proxyReq, req) => {
				if (isLocalSameOrigin(req.headers.origin, req.headers.host)) {
					proxyReq.setHeader("origin", targetOrigin);
				}
			});
		},
	};
}
