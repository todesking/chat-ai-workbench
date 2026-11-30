import { createServer, type Server } from "node:http";
import type { LookupFunction } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ipLiteral, isBlockedAddress } from "./address.ts";
import {
	BlockedAddressError,
	createGuardedFetch,
	createGuardedLookup,
	findBlockedAddressError,
	type GuardedFetch,
	type ResolveHost,
} from "./guarded-fetch.ts";

const BLOCKED = [
	"127.0.0.1",
	"127.255.0.9",
	"10.1.2.3",
	"172.16.0.1",
	"172.31.255.255",
	"192.168.1.1",
	"169.254.169.254",
	"100.64.0.1",
	"100.127.255.255",
	"0.0.0.0",
	"::",
	"::1",
	"fc00::1",
	"fd12:3456::1",
	"fe80::1",
	"::ffff:127.0.0.1",
	"::ffff:7f00:1",
	"::ffff:10.0.0.1",
	"::ffff:192.168.0.1",
	"::ffff:169.254.169.254",
	"::ffff:0.0.0.0",
	"::7f00:1",
	"::127.0.0.1",
	"::8.8.8.8",
	"::ffff:0:127.0.0.1",
	"::ffff:0:a00:1",
	"64:ff9b::7f00:1",
	"64:ff9b::10.0.0.1",
	"64:ff9b::169.254.169.254",
	"64:ff9b:1::808:808",
	"2002:7f00:1::",
	"2002:c0a8:101::1",
	"2002:a9fe:a9fe:1::1",
	"2001:0:4136:e378:8000:63bf:3fff:fdd2",
	"fe80::1%en0",
	"not-an-ip",
];

const ALLOWED = [
	"8.8.8.8",
	"93.184.216.34",
	"172.32.0.1",
	"100.128.0.1",
	"2606:4700:4700::1111",
	"::ffff:8.8.8.8",
	"::ffff:0:8.8.8.8",
	"64:ff9b::8.8.8.8",
	"64:ff9b::5db8:d822",
	"2002:808:808::1",
	"2001:db8::1",
	"2001:4860:4860::8888",
];

describe("isBlockedAddress", () => {
	it.each(BLOCKED)("blocks %s", (address) => {
		expect(isBlockedAddress(address)).toBe(true);
	});

	it.each(ALLOWED)("allows %s", (address) => {
		expect(isBlockedAddress(address)).toBe(false);
	});
});

describe("ipLiteral", () => {
	it("returns the address of an IP literal hostname", () => {
		expect(ipLiteral("127.0.0.1")).toBe("127.0.0.1");
		expect(ipLiteral("[::1]")).toBe("::1");
		expect(ipLiteral(new URL("http://[::ffff:127.0.0.1]/").hostname)).toBe(
			"::ffff:7f00:1",
		);
		expect(ipLiteral("example.com")).toBeUndefined();
	});
});

function callLookup(
	lookup: LookupFunction,
	options: { all?: boolean; family?: number },
): Promise<{ address: unknown; family: unknown }> {
	return new Promise((resolve, reject) => {
		lookup("host.test", options, (error, address, family) => {
			if (error) reject(error);
			else resolve({ address, family });
		});
	});
}

describe("createGuardedLookup", () => {
	const resolve: ResolveHost = async () => [
		{ address: "2606:4700:4700::1111", family: 6 },
		{ address: "93.184.216.34", family: 4 },
	];

	it("returns all addresses or the first one", async () => {
		const lookup = createGuardedLookup(resolve);
		await expect(callLookup(lookup, { all: true })).resolves.toEqual({
			address: [
				{ address: "2606:4700:4700::1111", family: 6 },
				{ address: "93.184.216.34", family: 4 },
			],
			family: undefined,
		});
		await expect(callLookup(lookup, {})).resolves.toEqual({
			address: "2606:4700:4700::1111",
			family: 6,
		});
		await expect(callLookup(lookup, { family: 4 })).resolves.toEqual({
			address: "93.184.216.34",
			family: 4,
		});
	});

	it("rejects a hostname with any blocked address", async () => {
		const lookup = createGuardedLookup(async () => [
			{ address: "93.184.216.34", family: 4 },
			{ address: "::ffff:10.0.0.1", family: 6 },
		]);
		const error = await callLookup(lookup, { all: true }).catch((e) => e);
		expect(error).toBeInstanceOf(BlockedAddressError);
		expect(error).toMatchObject({
			hostname: "host.test",
			address: "::ffff:10.0.0.1",
		});
	});

	it("passes resolution errors through", async () => {
		const failure = new Error("ENOTFOUND");
		const lookup = createGuardedLookup(async () => {
			throw failure;
		});
		await expect(callLookup(lookup, { all: true })).rejects.toBe(failure);
	});
});

describe("findBlockedAddressError", () => {
	it("finds the error in causes and aggregate errors", () => {
		const blocked = new BlockedAddressError("a.test", "10.0.0.1");
		const wrapped = new TypeError("fetch failed", {
			cause: new AggregateError([new Error("x"), blocked]),
		});
		expect(findBlockedAddressError(wrapped)).toBe(blocked);
		expect(findBlockedAddressError(new Error("other"))).toBeUndefined();
	});
});

describe("createGuardedFetch", () => {
	let guarded: GuardedFetch | undefined;
	let server: Server | undefined;

	afterEach(async () => {
		await guarded?.close();
		guarded = undefined;
		await new Promise<void>((resolve) => {
			if (server === undefined) resolve();
			else server.close(() => resolve());
		});
		server = undefined;
	});

	const init = () => ({
		headers: {},
		redirect: "manual" as const,
		signal: new AbortController().signal,
	});

	it.each([
		"http://127.0.0.1/",
		"http://[::1]/",
		"http://[::ffff:10.0.0.1]/",
		"http://0x7f.1/",
		"https://169.254.169.254/latest/meta-data",
	])("refuses the IP literal in %s without resolving", async (url) => {
		const resolve = vi.fn<ResolveHost>();
		guarded = createGuardedFetch({ resolve });
		await expect(guarded.fetch(url, init())).rejects.toBeInstanceOf(
			BlockedAddressError,
		);
		expect(resolve).not.toHaveBeenCalled();
	});

	it.each([
		["10.0.0.5", 4],
		["::ffff:192.168.0.10", 6],
		["fe80::1", 6],
	])("refuses a hostname that resolves to %s", async (address, family) => {
		guarded = createGuardedFetch({
			resolve: async () => [{ address, family }],
		});
		const error = await guarded
			.fetch("http://internal.test/", init())
			.catch((e) => e);
		expect(findBlockedAddressError(error)).toMatchObject({
			hostname: "internal.test",
			address,
		});
	});

	it("connects to the address returned by the guarded lookup", async () => {
		server = createServer((_req, res) => res.end("hello"));
		await new Promise<void>((resolve) =>
			server?.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		if (address === null || typeof address === "string") throw new Error();
		const { port } = address;
		const resolve = vi.fn<ResolveHost>(async () => [
			{ address: "127.0.0.1", family: 4 },
		]);
		guarded = createGuardedFetch({
			resolve,
			// Lets the test reach its own loopback server.
			isBlocked: (address) =>
				address !== "127.0.0.1" && isBlockedAddress(address),
		});
		const response = await guarded.fetch(`http://site.test:${port}/`, init());
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		const chunk = await reader?.read();
		expect(new TextDecoder().decode(chunk?.value)).toBe("hello");
		await reader?.cancel();
		expect(resolve).toHaveBeenCalledWith("site.test");
	});

	it("sends the method and body of a POST", async () => {
		const received: { method?: string; type?: string; body: string }[] = [];
		server = createServer((req, res) => {
			let body = "";
			req.setEncoding("utf8");
			req.on("data", (chunk: string) => {
				body += chunk;
			});
			req.on("end", () => {
				received.push({
					method: req.method,
					type: req.headers["content-type"],
					body,
				});
				res.end("ok");
			});
		});
		await new Promise<void>((resolve) =>
			server?.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		if (address === null || typeof address === "string") throw new Error();
		guarded = createGuardedFetch({
			resolve: async () => [{ address: "127.0.0.1", family: 4 }],
			isBlocked: (address) =>
				address !== "127.0.0.1" && isBlockedAddress(address),
		});
		const response = await guarded.fetch(
			`http://site.test:${address.port}/search`,
			{
				...init(),
				method: "POST",
				headers: { "content-type": "application/json" },
				body: '{"query":"q"}',
			},
		);
		expect(response.status).toBe(200);
		await response.body?.getReader().cancel();
		expect(received).toEqual([
			{ method: "POST", type: "application/json", body: '{"query":"q"}' },
		]);
	});
});
