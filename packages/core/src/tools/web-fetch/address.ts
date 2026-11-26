import { BlockList, isIP } from "node:net";

// Addresses a fetch must never connect to. IPv4-mapped IPv6 addresses
// (::ffff:a.b.c.d) are matched against the IPv4 rules by BlockList.
const blockList = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8], // unspecified / "this network"
	["10.0.0.0", 8],
	["100.64.0.0", 10], // CGNAT
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
	["224.0.0.0", 4], // multicast
	["240.0.0.0", 4], // reserved and broadcast
] as const) {
	blockList.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
	["::", 128],
	["::1", 128],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8], // multicast
] as const) {
	blockList.addSubnet(network, prefix, "ipv6");
}

// Anything that is not a valid IP address is treated as blocked.
export function isBlockedAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 0) return true;
	return blockList.check(address, family === 4 ? "ipv4" : "ipv6");
}

// The IP address of a URL hostname that is an IP literal (IPv6 literals
// come bracketed from URL), or undefined for a domain name.
export function ipLiteral(hostname: string): string | undefined {
	const host =
		hostname.startsWith("[") && hostname.endsWith("]")
			? hostname.slice(1, -1)
			: hostname;
	return isIP(host) === 0 ? undefined : host;
}
