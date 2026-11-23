import { CliError, parseCliArgs, USAGE } from "./cli.ts";
import { startServer } from "./server.ts";

async function main(): Promise<void> {
	let options: ReturnType<typeof parseCliArgs>;
	try {
		options = parseCliArgs(process.argv.slice(2));
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		console.error(`${error.message}\n\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	if (options.help) {
		console.log(USAGE);
		return;
	}
	const server = await startServer(options);
	console.log(`Data directory: ${server.dataDir}`);
	console.log(`Server listening on ${server.url}`);
	let closing = false;
	const stop = () => {
		if (closing) return;
		closing = true;
		server.close().then(
			() => process.exit(0),
			(error: unknown) => {
				console.error(error);
				process.exit(1);
			},
		);
	};
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
