import { createGuardedFetch, type GuardedFetch } from "@caw/core/testing";

// The host name under which tools reach the test site (`TestSite`). Tools
// refuse loopback IP literals in URLs themselves, so the site needs a name.
export const SITE_HOST = "site.e2e.test";

// What tools get from outside the test site: the body answered as JSON, by
// the URL requested.
export type ToolAnswers = Map<string, unknown>;

// The fetch given to the app server's tools: `SITE_HOST` resolves to the
// loopback address of the test site, the URLs of `answers` are answered
// without a request, and everything else fails, so tools never reach the
// network.
export function createSiteToolFetch(
	answers: ToolAnswers = new Map(),
): GuardedFetch {
	const guarded = createGuardedFetch({
		resolve: async (hostname) => {
			if (hostname !== SITE_HOST) {
				throw new Error(`Unknown host in E2E tests: ${hostname}`);
			}
			return [{ address: "127.0.0.1", family: 4 }];
		},
		isBlocked: () => false,
	});
	return {
		...guarded,
		fetch: async (url, init) =>
			answers.has(url)
				? Response.json(answers.get(url))
				: guarded.fetch(url, init),
	};
}
