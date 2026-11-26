import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import type { ToolFetch } from "../types.ts";
import { ipLiteral, isBlockedAddress } from "./address.ts";

export class BlockedAddressError extends Error {
	override name = "BlockedAddressError";
	readonly code = "blocked_address";
	readonly hostname: string;
	readonly address: string;

	constructor(hostname: string, address: string) {
		super(
			hostname === address
				? `Blocked address: ${address}`
				: `Blocked address: ${hostname} resolves to ${address}`,
		);
		this.hostname = hostname;
		this.address = address;
	}
}

// Finds a BlockedAddressError in an error's cause chain (fetch wraps
// connection errors as `TypeError: fetch failed`).
export function findBlockedAddressError(
	error: unknown,
): BlockedAddressError | undefined {
	const seen = new Set<unknown>();
	const queue: unknown[] = [error];
	while (queue.length > 0) {
		const current = queue.shift();
		if (current instanceof BlockedAddressError) return current;
		if (!(current instanceof Error) || seen.has(current)) continue;
		seen.add(current);
		queue.push(current.cause);
		if (current instanceof AggregateError) queue.push(...current.errors);
	}
	return undefined;
}

export type ResolvedAddress = { address: string; family: number };

export type ResolveHost = (hostname: string) => Promise<ResolvedAddress[]>;

export type AddressFilter = (address: string) => boolean;

const resolveWithDns: ResolveHost = (hostname) =>
	dnsLookup(hostname, { all: true, order: "verbatim" });

function familyNumber(family: number | string | undefined): number {
	if (family === "IPv4") return 4;
	if (family === "IPv6") return 6;
	return typeof family === "number" ? family : 0;
}

// A `net.connect` lookup that refuses hostnames resolving to a blocked
// address. Checking at connection time means the address that was checked is
// the one connected to (no DNS rebinding between a check and the connection).
export function createGuardedLookup(
	resolve: ResolveHost = resolveWithDns,
	isBlocked: AddressFilter = isBlockedAddress,
): LookupFunction {
	return (hostname, options, callback) => {
		resolve(hostname).then(
			(addresses) => {
				const blocked = addresses.find((entry) => isBlocked(entry.address));
				if (blocked !== undefined) {
					callback(new BlockedAddressError(hostname, blocked.address), "");
					return;
				}
				const family = familyNumber(options.family);
				const candidates = addresses
					.filter((entry) => family === 0 || entry.family === family)
					.map((entry) => ({ address: entry.address, family: entry.family }));
				const first = candidates[0];
				if (first === undefined) {
					callback(new Error(`No address found for ${hostname}`), "");
				} else if (options.all) {
					callback(null, candidates);
				} else {
					callback(null, first.address, first.family);
				}
			},
			(error: unknown) => {
				callback(error instanceof Error ? error : new Error(String(error)), "");
			},
		);
	};
}

export type GuardedFetchOptions = {
	resolve?: ResolveHost;
	isBlocked?: AddressFilter;
};

export type GuardedFetch = {
	fetch: ToolFetch;
	close(): Promise<void>;
};

// A fetch that refuses blocked destinations: IP literals before connecting,
// and resolved addresses inside the connection's lookup.
export function createGuardedFetch(
	options: GuardedFetchOptions = {},
): GuardedFetch {
	const isBlocked = options.isBlocked ?? isBlockedAddress;
	const agent = new Agent({
		connect: { lookup: createGuardedLookup(options.resolve, isBlocked) },
	});
	return {
		async fetch(url, init) {
			const hostname = new URL(url).hostname;
			const literal = ipLiteral(hostname);
			if (literal !== undefined && isBlocked(literal)) {
				throw new BlockedAddressError(literal, literal);
			}
			return undiciFetch(url, { ...init, dispatcher: agent });
		},
		close: () => agent.close(),
	};
}

let sharedFetch: GuardedFetch | undefined;

// The fetch used by tools outside tests.
export const defaultToolFetch: ToolFetch = (url, init) => {
	sharedFetch ??= createGuardedFetch();
	return sharedFetch.fetch(url, init);
};
