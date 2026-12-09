import type { ProxyOptions } from "vite";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

// URL normalizes IPv4 hosts (including numeric forms) to dotted quads and
// keeps IPv6 hosts in brackets.
const IP_HOSTNAME = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/;

// Parses the comma-separated host list of CAW_DEV_ALLOWED_HOSTS. Entries use
// Vite's `server.allowedHosts` syntax (".example.com" also allows subdomains).
export function parseAllowedHosts(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) => host !== "");
}

// A hostname that DNS rebinding cannot point at the dev server: a local name,
// an IP address, or one of the explicitly allowed hosts.
function isTrustedHostname(hostname: string, allowedHosts: string[]): boolean {
	if (LOCAL_HOSTNAMES.has(hostname) || IP_HOSTNAME.test(hostname)) return true;
	return allowedHosts.some((allowed) =>
		allowed.startsWith(".")
			? hostname === allowed.slice(1) || hostname.endsWith(allowed)
			: hostname === allowed,
	);
}

// True when a request comes from a page served by this dev server itself:
// the Origin matches the Host the browser used, and that Host is trusted
// (a rebound foreign hostname would also look same-origin).
export function isTrustedSameOrigin(
	origin: string | undefined,
	host: string | undefined,
	allowedHosts: string[] = [],
): boolean {
	if (origin === undefined || host === undefined) return false;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	return (
		url.host === host.toLowerCase() &&
		isTrustedHostname(url.hostname, allowedHosts)
	);
}

// Proxies the API and presents same-origin requests to it as coming from the
// API server's own origin, so it works whatever host and port Vite is reached
// on. Other origins are forwarded unchanged and rejected by the API server.
export function apiProxy(
	target: string,
	options: { allowedHosts?: string[] } = {},
): ProxyOptions {
	const targetOrigin = new URL(target).origin;
	const allowedHosts = options.allowedHosts ?? [];
	return {
		target,
		changeOrigin: true,
		configure(proxy) {
			proxy.on("proxyReq", (proxyReq, req) => {
				if (
					isTrustedSameOrigin(
						req.headers.origin,
						req.headers.host,
						allowedHosts,
					)
				) {
					proxyReq.setHeader("origin", targetOrigin);
				}
			});
		},
	};
}
