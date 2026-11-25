import { describe, expect, it } from "vitest";
import { apiProxy, isLocalSameOrigin } from "./dev-proxy.ts";

describe("isLocalSameOrigin", () => {
	it("accepts pages served by the dev server on any port", () => {
		expect(isLocalSameOrigin("http://localhost:5173", "localhost:5173")).toBe(
			true,
		);
		expect(isLocalSameOrigin("http://localhost:5174", "localhost:5174")).toBe(
			true,
		);
		expect(isLocalSameOrigin("http://127.0.0.1:5180", "127.0.0.1:5180")).toBe(
			true,
		);
		expect(isLocalSameOrigin("http://[::1]:5173", "[::1]:5173")).toBe(true);
		expect(isLocalSameOrigin("http://LOCALHOST:5173", "LocalHost:5173")).toBe(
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
			expect(isLocalSameOrigin(origin, host)).toBe(false);
		}
	});

	it("rejects missing headers", () => {
		expect(isLocalSameOrigin(undefined, "localhost:5173")).toBe(false);
		expect(isLocalSameOrigin("http://localhost:5173", undefined)).toBe(false);
	});
});

describe("apiProxy", () => {
	type Listener = (
		proxyReq: { setHeader: (name: string, value: string) => void },
		req: { headers: { origin?: string; host?: string } },
	) => void;

	function run(headers: { origin?: string; host?: string }) {
		let listener: Listener | undefined;
		const proxy = {
			on: (event: string, fn: Listener) => {
				if (event === "proxyReq") listener = fn;
			},
		};
		const options = apiProxy("http://localhost:8787");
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

	it("leaves other origins for the API server to reject", () => {
		expect(
			run({ origin: "https://evil.example", host: "localhost:5174" }).set,
		).toEqual({});
		expect(run({ host: "localhost:5174" }).set).toEqual({});
	});
});
