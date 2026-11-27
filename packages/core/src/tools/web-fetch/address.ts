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
	if (family === 4) return blockList.check(address, "ipv4");
	if (blockList.check(address, "ipv6")) return true;
	const groups = ipv6Groups(address);
	return groups === undefined || isBlockedIpv6Groups(groups);
}

// The eight 16-bit groups of an IPv6 address (zone ID ignored).
function ipv6Groups(address: string): number[] | undefined {
	const zoneless = address.split("%", 1)[0] ?? "";
	let host: string;
	try {
		// URL normalizes the address to hex groups, including a dotted tail.
		host = new URL(`http://[${zoneless}]/`).hostname.slice(1, -1);
	} catch {
		return undefined;
	}
	const parse = (text: string | undefined) =>
		text ? text.split(":").map((group) => Number.parseInt(group, 16)) : [];
	const [left, right] = host.split("::");
	const head = parse(left);
	if (right === undefined) return head;
	const tail = parse(right);
	const zeros = Array<number>(8 - head.length - tail.length).fill(0);
	return [...head, ...zeros, ...tail];
}

function ipv4FromGroups(high: number, low: number): string {
	return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

// IPv6 forms that embed or route to an IPv4 address.
function isBlockedIpv6Groups(groups: number[]): boolean {
	const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups;
	const zeroUpTo = (end: number) => groups.slice(0, end).every((g) => g === 0);
	const embedded = () => blockList.check(ipv4FromGroups(g6, g7), "ipv4");
	// ::/96, IPv4-compatible (deprecated, never a public destination)
	if (zeroUpTo(6)) return true;
	// ::ffff:0:0/96, IPv4-mapped
	if (zeroUpTo(5) && g5 === 0xffff) return embedded();
	// ::ffff:0:0:0/96, IPv4-translated (SIIT)
	if (zeroUpTo(4) && g4 === 0xffff && g5 === 0) return embedded();
	if (g0 === 0x64 && g1 === 0xff9b) {
		// 64:ff9b::/96, well-known NAT64 prefix
		if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded();
		// 64:ff9b:1::/48, local-use NAT64 prefix
		if (g2 === 1) return true;
	}
	// 2002::/16, 6to4 (IPv4 in the second and third groups)
	if (g0 === 0x2002) {
		return blockList.check(ipv4FromGroups(g1 ?? 0, g2 ?? 0), "ipv4");
	}
	// 2001::/32, Teredo (the client address is obfuscated)
	if (g0 === 0x2001 && g1 === 0) return true;
	return false;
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
