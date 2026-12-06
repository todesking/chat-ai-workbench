import { createGuardedFetch, type GuardedFetch } from "@caw/core";

// The host name under which tools reach the test site (`TestSite`). Tools
// refuse loopback IP literals in URLs themselves, so the site needs a name.
export const SITE_HOST = "site.e2e.test";

// The fetch given to the app server's tools: `SITE_HOST` resolves to the
// loopback address of the test site and every other host name fails, so
// tools never reach the network.
export function createSiteToolFetch(): GuardedFetch {
	return createGuardedFetch({
		resolve: async (hostname) => {
			if (hostname !== SITE_HOST) {
				throw new Error(`Unknown host in E2E tests: ${hostname}`);
			}
			return [{ address: "127.0.0.1", family: 4 }];
		},
		isBlocked: () => false,
	});
}
