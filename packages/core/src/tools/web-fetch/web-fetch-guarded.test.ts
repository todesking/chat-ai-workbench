import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { testToolContext } from "../test-helpers.ts";
import { isBlockedAddress } from "./address.ts";
import { createGuardedFetch, type GuardedFetch } from "./guarded-fetch.ts";
import { run } from "./test-helpers.ts";

describe("web_fetch with the guarded fetch", () => {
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

	it("refuses a hostname that resolves to a blocked address", async () => {
		guarded = createGuardedFetch({
			resolve: async () => [{ address: "10.0.0.1", family: 4 }],
		});
		const result = await run(
			testToolContext({ fetch: guarded.fetch }),
			"https://internal.test/",
		);
		expect(result).toEqual({
			isError: true,
			output: {
				url: "https://internal.test/",
				error: "blocked_address",
				message: "Blocked address: internal.test resolves to 10.0.0.1",
			},
		});
	});

	it("refuses a redirect to a hostname that resolves to a blocked address", async () => {
		server = createServer((_req, res) => {
			res.writeHead(302, { location: "http://intranet.test/" }).end();
		});
		await new Promise<void>((resolve) =>
			server?.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		if (address === null || typeof address === "string") throw new Error();
		const hosts: Record<string, string> = {
			// Stands in for a public host; the test server listens on loopback.
			"public.test": "127.0.0.1",
			"intranet.test": "192.168.10.20",
		};
		guarded = createGuardedFetch({
			resolve: async (hostname) => [
				{ address: hosts[hostname] ?? "", family: 4 },
			],
			isBlocked: (ip) => ip !== "127.0.0.1" && isBlockedAddress(ip),
		});
		const url = `http://public.test:${address.port}/`;
		const result = await run(testToolContext({ fetch: guarded.fetch }), url);
		expect(result).toEqual({
			isError: true,
			output: {
				url,
				error: "blocked_address",
				message: "Blocked address: intranet.test resolves to 192.168.10.20",
			},
		});
	});
});
