import { parseArgs } from "node:util";

export type CliOptions = {
	dataDir?: string;
	port?: number;
	dev: boolean;
	help: boolean;
};

export const USAGE = `Usage: chat-ai-workbench-server [options]

Options:
  --data-dir <dir>  Data directory (default: $CAW_DATA_DIR, then
                    $XDG_DATA_HOME/chat-ai-workbench or
                    ~/.local/share/chat-ai-workbench)
  --port <port>     Port to listen on (default: config.json server.port, then 8787)
  --dev             Also accept requests from the Vite dev server
  -h, --help        Show this help
`;

export class CliError extends Error {
	override name = "CliError";
}

export function parseCliArgs(args: string[]): CliOptions {
	let values: ReturnType<typeof parse>["values"];
	try {
		values = parse(args).values;
	} catch (error) {
		throw new CliError(error instanceof Error ? error.message : String(error));
	}
	let port: number | undefined;
	if (values.port !== undefined) {
		port = Number(values.port);
		if (!/^\d+$/.test(values.port) || port > 65535) {
			throw new CliError(`Invalid port: ${values.port}`);
		}
	}
	if (values["data-dir"] === "") throw new CliError("--data-dir is empty");
	return {
		...(values["data-dir"] === undefined
			? {}
			: { dataDir: values["data-dir"] }),
		...(port === undefined ? {} : { port }),
		dev: values.dev ?? false,
		help: values.help ?? false,
	};
}

function parse(args: string[]) {
	return parseArgs({
		args,
		strict: true,
		allowPositionals: false,
		options: {
			"data-dir": { type: "string" },
			port: { type: "string" },
			dev: { type: "boolean" },
			help: { type: "boolean", short: "h" },
		},
	});
}
