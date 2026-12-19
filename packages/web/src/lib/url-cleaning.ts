type UrlRule = {
	// Matches these hosts and their subdomains; every host when omitted.
	domains?: string[];
	path?: RegExp;
	// Exact keys, or a prefix when ending with `*`; "all" drops every parameter.
	remove: "all" | string[];
};

const URL_RULES: UrlRule[] = [
	{
		remove: [
			"utm_*",
			"fbclid",
			"gclid",
			"dclid",
			"gbraid",
			"wbraid",
			"msclkid",
			"yclid",
			"mc_cid",
			"mc_eid",
			"_hsenc",
			"_hsmi",
			"igshid",
		],
	},
	{
		domains: ["x.com", "twitter.com"],
		path: /^\/[^/]+\/status\/\d+\/?$/,
		remove: "all",
	},
	{
		domains: ["x.com", "twitter.com"],
		remove: ["s", "t", "a", "ref_src", "ref_url"],
	},
	{ domains: ["youtube.com", "youtu.be"], remove: ["si", "feature", "pp"] },
	{ domains: ["instagram.com"], remove: ["igsh"] },
];

function hostMatches(host: string, domains: string[] | undefined): boolean {
	if (domains === undefined) return true;
	return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

function keyMatches(key: string, patterns: string[]): boolean {
	return patterns.some((p) =>
		p.endsWith("*") ? key.startsWith(p.slice(0, -1)) : key === p,
	);
}

function decodeKey(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export function cleanUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return url;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
	const hashAt = url.indexOf("#");
	const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt);
	const hash = hashAt === -1 ? "" : url.slice(hashAt);
	const queryAt = beforeHash.indexOf("?");
	if (queryAt === -1) return url;
	const base = beforeHash.slice(0, queryAt);
	const query = beforeHash.slice(queryAt + 1);

	const host = parsed.hostname.toLowerCase();
	const rules = URL_RULES.filter(
		(rule) =>
			hostMatches(host, rule.domains) &&
			(rule.path === undefined || rule.path.test(parsed.pathname)),
	);
	if (rules.length === 0) return url;
	const dropAll = rules.some((rule) => rule.remove === "all");
	const patterns = rules.flatMap((rule) =>
		rule.remove === "all" ? [] : rule.remove,
	);
	const kept = dropAll
		? []
		: query
				.split("&")
				.filter(
					(param) =>
						!keyMatches(decodeKey(param.split("=")[0] ?? ""), patterns),
				);
	if (!dropAll && kept.length === query.split("&").length) return url;
	return `${base}${kept.length > 0 ? `?${kept.join("&")}` : ""}${hash}`;
}

// Only a paste that is one URL (surrounding whitespace aside) is cleaned:
// URLs inside text or Markdown are left as written.
export function cleanPastedUrl(text: string): string | undefined {
	const match = /^(\s*)(https?:\/\/\S+)(\s*)$/.exec(text);
	if (match === null) return undefined;
	const [, before = "", url = "", after = ""] = match;
	const cleaned = cleanUrl(url);
	return cleaned === url ? undefined : `${before}${cleaned}${after}`;
}
