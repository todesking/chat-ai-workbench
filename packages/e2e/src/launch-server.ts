// Starts the app server for `ChildServer` (child-server.ts):
// `node launch-server.ts --data-dir <dir> --port <port>`. Unlike main.ts it
// serves the built web app and gives tools the test site's fetch.
import { parseArgs } from "node:util";
import { startServer } from "@caw/server";
import { WEB_ROOT } from "./server.ts";
import { createSiteToolFetch } from "./tool-fetch.ts";

const { values } = parseArgs({
	options: {
		"data-dir": { type: "string" },
		port: { type: "string" },
	},
});
const dataDir = values["data-dir"];
if (dataDir === undefined) throw new Error("--data-dir is required");
const toolFetch = createSiteToolFetch();
const server = await startServer({
	dataDir,
	port: Number(values.port ?? "0"),
	webRoot: WEB_ROOT,
	env: {},
	runner: { toolFetch: toolFetch.fetch },
});
console.log(`Server listening on ${server.url}`);

let closing = false;
const stop = () => {
	if (closing) return;
	closing = true;
	server
		.close()
		.then(() => toolFetch.close())
		.then(
			() => process.exit(0),
			(error: unknown) => {
				console.error(error);
				process.exit(1);
			},
		);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
