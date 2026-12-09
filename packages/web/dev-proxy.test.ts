import { describe, expect, it } from "vitest";
import {
	apiProxy,
	isTrustedSameOrigin,
	parseAllowedHosts,
} from "./dev-proxy.ts";

describe("isTrustedSameOrigin", () => {
	it("accepts pages served by the dev server on any port", () => {
		expect(isTrustedSameOrigin("http://localhost:5173", "localhost:5173")).toBe(
			true,
		);
		expect(isTrustedSameOrigin("http://localhost:5174", "localhost:5174")).toBe(
			true,
		);
		expect(isTrustedSameOrigin("http://127.0.0.1:5180", "127.0.0.1:5180")).toBe(
			true,
		);
		expect(isTrustedSameOrigin("http://[::1]:5173", "[::1]:5173")).toBe(true);
		expect(isTrustedSameOrigin("http://LOCALHOST:5173", "LocalHost:5173")).toBe(
			true,
		);
	});

	it("rejects other origins", () => {
		for (const [origin, host] of [
			["http://localhost:3000", "localhost:5173"],
			["http://127.0.0.1:5173", "localhost:5173"],
			["https://evil.example", "localhost:5173"],
			// A rebound foreign hostname looks same-origin but is not local.
			["http://evil.example:5173", "evil.example:5173"],
			["null", "localhost:5173"],
			["file://", "localhost:5173"],
		] as const) {
			expect(isTrustedSameOrigin(origin, host)).toBe(false);
		}
	});

	it("accepts pages reached by an IP address, which cannot be rebound", () => {
		expect(
			isTrustedSameOrigin("http://100.64.1.2:5173", "100.64.1.2:5173"),
		).toBe(true);
		expect(
			isTrustedSameOrigin(
				"http://[fd7a:115c:a1e0::1]:5173",
				"[fd7a:115c:a1e0::1]:5173",
			),
		).toBe(true);
		expect(
			isTrustedSameOrigin("http://100.64.1.2:5173", "100.64.1.3:5173"),
		).toBe(false);
	});

	it("accepts the allowed hosts, with Vite's leading-dot syntax", () => {
		const allowed = ["mac.tailnet.ts.net", ".example.test"];
		for (const host of [
			"mac.tailnet.ts.net:5173",
			"example.test:5173",
			"a.b.example.test:5173",
		]) {
			expect(isTrustedSameOrigin(`http://${host}`, host, allowed)).toBe(true);
		}
		for (const host of [
			"other.tailnet.ts.net:5173",
			"evil-example.test:5173",
			"example.test.evil:5173",
		]) {
			expect(isTrustedSameOrigin(`http://${host}`, host, allowed)).toBe(false);
		}
	});

	it("rejects missing headers", () => {
		expect(isTrustedSameOrigin(undefined, "localhost:5173")).toBe(false);
		expect(isTrustedSameOrigin("http://localhost:5173", undefined)).toBe(false);
	});
});

describe("apiProxy", () => {
	type Listener = (
		proxyReq: { setHeader: (name: string, value: string) => void },
		req: { headers: { origin?: string; host?: string } },
	) => void;

	function run(
		headers: { origin?: string; host?: string },
		allowedHosts?: string[],
	) {
		let listener: Listener | undefined;
		const proxy = {
			on: (event: string, fn: Listener) => {
				if (event === "proxyReq") listener = fn;
			},
		};
		const options = apiProxy(
			"http://localhost:8787",
			allowedHosts === undefined ? {} : { allowedHosts },
		);
		// TODO: the fake only implements the `on` method that `configure` uses.
		options.configure?.(proxy as never, options);
		const set: Record<string, string> = {};
		listener?.(
			{ setHeader: (name, value) => (set[name] = value) },
			{ headers },
		);
		return { options, set };
	}

	it("rewrites the Origin of same-origin requests to the API server's", () => {
		const { options, set } = run({
			origin: "http://localhost:5174",
			host: "localhost:5174",
		});
		expect(options).toMatchObject({
			target: "http://localhost:8787",
			changeOrigin: true,
		});
		expect(set).toEqual({ origin: "http://localhost:8787" });
	});

	it("rewrites the Origin of pages on an allowed host", () => {
		const headers = {
			origin: "http://mac.tailnet.ts.net:5173",
			host: "mac.tailnet.ts.net:5173",
		};
		expect(run(headers, ["mac.tailnet.ts.net"]).set).toEqual({
			origin: "http://localhost:8787",
		});
		expect(run(headers).set).toEqual({});
	});

	it("leaves other origins for the API server to reject", () => {
		expect(
			run({ origin: "https://evil.example", host: "localhost:5174" }).set,
		).toEqual({});
		expect(run({ host: "localhost:5174" }).set).toEqual({});
	});
});

describe("parseAllowedHosts", () => {
	it("splits, trims and lowercases a comma-separated list", () => {
		expect(parseAllowedHosts(" Mac.tailnet.ts.net , .example.test,, ")).toEqual(
			["mac.tailnet.ts.net", ".example.test"],
		);
		expect(parseAllowedHosts(undefined)).toEqual([]);
		expect(parseAllowedHosts("")).toEqual([]);
	});
});
