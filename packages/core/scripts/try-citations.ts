import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { ChatGptAuth } from "../src/chatgpt/oauth.ts";
import { ApiKeyError } from "../src/config/api-key.ts";
import { resolveDataPaths } from "../src/config/paths.ts";
import { Providers } from "../src/config/providers.ts";
import { ConfigStore } from "../src/config/store.ts";
import { lockDataDir } from "../src/data-dir-lock.ts";
import { errorMessage } from "../src/error-message.ts";
import { streamLlm } from "../src/llm/adapter.ts";
import type {
	FetchFunction,
	LlmAdapterOptions,
	LlmError,
	ResolvedProvider,
} from "../src/llm/types.ts";
import { consoleLogger } from "../src/logger.ts";
import { defaultToolRegistry } from "../src/tools/builtin.ts";
import {
	citationConversation,
	TOPIC_NAMES,
	type TopicName,
} from "./citation-conversations.ts";
import {
	type CitationCounts,
	type MarkerForm,
	scoreCitations,
} from "./score-citations.ts";

const CONCURRENCY = 3;
const RUN_TIMEOUT_MS = 180_000;

const USAGE = `Usage: node packages/core/scripts/try-citations.ts --provider <id> --model <model> [options]

Asks a model questions whose answers are in made-up tool results, and counts
the citation markers it writes. Stop the server first.

Options:
  --provider <id>   ID of a provider in config.json
  --model <model>   Model to ask
  --form <form>     How markers are written: marker (default) or bracket
  --runs <n>        How often to ask each of the ${TOPIC_NAMES.length} questions (default: 3)
  --data-dir <dir>  Data directory (default: the server's)
  -h, --help        Show this help
`;

export class UsageError extends Error {
	override name = "UsageError";
}

export type TryCitationsOptions = {
	provider: string;
	model: string;
	form: MarkerForm;
	runs: number;
	dataDir?: string;
};

function parse(args: string[]) {
	return parseArgs({
		args,
		strict: true,
		allowPositionals: false,
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			form: { type: "string", default: "marker" },
			runs: { type: "string", default: "3" },
			"data-dir": { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	}).values;
}

export function parseCliArgs(args: string[]): TryCitationsOptions | "help" {
	let values: ReturnType<typeof parse>;
	try {
		values = parse(args);
	} catch (error) {
		throw new UsageError(errorMessage(error));
	}
	if (values.help) return "help";
	const { provider, model, form, runs, "data-dir": dataDir } = values;
	if (!provider) throw new UsageError("--provider is required");
	if (!model) throw new UsageError("--model is required");
	if (form !== "marker" && form !== "bracket") {
		throw new UsageError(`Invalid form: ${form}`);
	}
	if (!/^[1-9]\d{0,3}$/.test(runs)) {
		throw new UsageError(`Invalid number of runs: ${runs}`);
	}
	if (dataDir === "") throw new UsageError("--data-dir is empty");
	return {
		provider,
		model,
		form,
		runs: Number(runs),
		...(dataDir === undefined ? {} : { dataDir }),
	};
}

export type TryCitationsEnvironment = {
	print(text: string): void;
	env?: Record<string, string | undefined>;
	fetch?: FetchFunction;
	retry?: LlmAdapterOptions["retry"];
};

async function resolveProvider(
	id: string,
	config: ConfigStore,
	{ env, fetch }: TryCitationsEnvironment,
): Promise<ResolvedProvider> {
	const loadError = config.getLoadError();
	if (loadError !== null) {
		// Its message may quote the file, which may have tokens in its headers.
		throw new Error(
			`${config.paths.configPath} cannot be used (${loadError.kind} error)`,
		);
	}
	const { providers } = config.getConfig();
	if (!Object.hasOwn(providers, id)) {
		throw new Error(
			`No provider ${id} in config.json, which has: ${Object.keys(providers).join(", ") || "(none)"}`,
		);
	}
	const chatgptAuth = new ChatGptAuth({
		path: config.paths.chatgptAuthPath,
		logger: consoleLogger,
		fetch,
	});
	try {
		return await new Providers({ config, chatgptAuth, env }).resolve(id);
	} catch (error) {
		// The message has the command and what it wrote to stderr.
		if (error instanceof ApiKeyError && error.code.startsWith("command-")) {
			throw new Error(`The command for the API key failed (${error.code})`);
		}
		throw error;
	}
}

// Providers may repeat what they were sent in their errors.
function redact(text: string, { apiKey, headers }: ResolvedProvider): string {
	const secrets = Object.values(headers ?? {})
		.flatMap((value) => [value, ...value.split(/\s+/)])
		.filter((value) => value.length >= 8);
	if (apiKey) secrets.push(apiKey);
	return secrets
		.sort((a, b) => b.length - a.length)
		.reduce((result, secret) => result.replaceAll(secret, "[REDACTED]"), text);
}

function describeError(error: LlmError, provider: ResolvedProvider): string {
	if (error.code === "aborted") {
		return `timed out after ${RUN_TIMEOUT_MS / 1000} s`;
	}
	const status = error.status === undefined ? "" : ` (HTTP ${error.status})`;
	// The message may have a part of the key.
	if (error.code === "authentication_failed") return `${error.code}${status}`;
	return `${error.code}${status}: ${redact(error.message, provider)}`;
}

type Reply = { text: string; finishReason: string } | { error: LlmError };

async function ask(
	topic: TopicName,
	provider: ResolvedProvider,
	{ provider: id, model, form }: TryCitationsOptions,
	{ fetch, retry }: TryCitationsEnvironment,
): Promise<Reply & { sourceIds: string[] }> {
	const { system, messages, loadBlob, sourceIds } = citationConversation(
		topic,
		form,
	);
	const stream = streamLlm(
		{
			provider,
			settings: { provider: id, model, system },
			messages,
			loadBlob,
			tools: defaultToolRegistry.llmTools({ kagi_search: {}, web_fetch: {} }),
			toolChoice: "none",
			signal: AbortSignal.timeout(RUN_TIMEOUT_MS),
		},
		{ fetch, retry },
	);
	const texts = new Map<number, string>();
	for await (const event of stream) {
		if (event.type === "part-start" && event.partType === "text") {
			texts.set(event.index, "");
		} else if (event.type === "delta") {
			const text = texts.get(event.index);
			if (text !== undefined) texts.set(event.index, text + event.text);
		} else if (event.type === "finish") {
			const text = [...texts.values()].join("\n\n");
			return { text, finishReason: event.finishReason, sourceIds };
		} else if (event.type === "error") {
			return { error: event, sourceIds };
		}
	}
	return {
		error: {
			code: "stream_error",
			message: "The response ended without finishing",
			retryable: true,
		},
		sourceIds,
	};
}

type Tally = { replies: number; failed: number; counts: CitationCounts };

function newTally(): Tally {
	return {
		replies: 0,
		failed: 0,
		counts: { valid: 0, unknown: 0, malformed: 0, bare: 0, inCodeOrBold: 0 },
	};
}

function add(tally: Tally, counts: CitationCounts): void {
	tally.replies++;
	tally.counts.valid += counts.valid;
	tally.counts.unknown += counts.unknown;
	tally.counts.malformed += counts.malformed;
	tally.counts.bare += counts.bare;
	tally.counts.inCodeOrBold += counts.inCodeOrBold;
}

function describeCounts(counts: CitationCounts): string {
	return [
		`valid ${counts.valid}`,
		`unknown source ${counts.unknown}`,
		`malformed ${counts.malformed}`,
		`bare id ${counts.bare}`,
		`in code or bold ${counts.inCodeOrBold}`,
	].join(", ");
}

async function askAll(
	provider: ResolvedProvider,
	options: TryCitationsOptions,
	environment: TryCitationsEnvironment,
): Promise<boolean> {
	const { print } = environment;
	const { form, runs } = options;
	const tallies: Record<TopicName, Tally> = { ja: newTally(), en: newTally() };
	const total = newTally();
	const jobs = Array.from({ length: runs }, (_, index) =>
		TOPIC_NAMES.map((topic) => ({ topic, run: index + 1 })),
	).flat();
	const queue = jobs.values();
	// After an error that the other requests would get as well.
	let stopped = false;

	const work = async () => {
		for (const { topic, run } of queue) {
			if (stopped) return;
			const tally = tallies[topic];
			const startedAt = performance.now();
			const reply = await ask(topic, provider, options, environment);
			const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
			const title = `=== ${topic} ${run}/${runs}, ${seconds} s`;
			if ("error" in reply) {
				const { error } = reply;
				if (!error.retryable && error.code !== "aborted") stopped = true;
				tally.failed++;
				total.failed++;
				print(`${title}: failed: ${describeError(error, provider)}\n`);
				continue;
			}
			const score = scoreCitations(reply.text, form, reply.sourceIds);
			add(tally, score);
			add(total, score);
			print(
				`${title}, finish reason ${reply.finishReason}\n${describeCounts(score)}\n\n${score.visibleText}\n`,
			);
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, work));

	const notSent = jobs.length - total.replies - total.failed;
	print(
		[
			`=== Summary: provider ${options.provider}, model ${options.model}, form ${form}`,
			...Object.entries({ ...tallies, all: total }).map(
				([name, { replies, failed, counts }]) =>
					`${name}: ${replies} replies${failed === 0 ? "" : ` (${failed} failed)`}: ${describeCounts(counts)}`,
			),
			...(notSent === 0 ? [] : [`${notSent} not sent because of an error`]),
		].join("\n"),
	);
	return total.replies === jobs.length;
}

// Returns whether every request got a reply.
export async function tryCitations(
	options: TryCitationsOptions,
	environment: TryCitationsEnvironment,
): Promise<boolean> {
	const { dataDir } = options;
	const { env } = environment;
	const paths = resolveDataPaths({ dataDir, env });
	// ConfigStore would create it.
	if (!existsSync(paths.configPath) || !existsSync(paths.dataDir)) {
		throw new Error(`No config.json at ${paths.configPath}`);
	}
	// Two processes that refresh the same ChatGPT sign-in would break it.
	const lock = lockDataDir(paths.dataDir);
	try {
		const config = ConfigStore.open({ dataDir, env, watch: false });
		try {
			const provider = await resolveProvider(
				options.provider,
				config,
				environment,
			);
			return await askAll(provider, options, environment);
		} finally {
			config.close();
		}
	} finally {
		lock.release();
	}
}

async function main(): Promise<void> {
	try {
		const options = parseCliArgs(process.argv.slice(2));
		if (options === "help") {
			console.log(USAGE);
			return;
		}
		// Importing undici turns off Node's own use of the proxy variables.
		setGlobalDispatcher(new EnvHttpProxyAgent());
		const ok = await tryCitations(options, { print: console.log });
		if (!ok) process.exitCode = 1;
	} catch (error) {
		// Only the message: the other properties may have more in them.
		console.error(errorMessage(error));
		if (error instanceof UsageError) console.error(`\n${USAGE}`);
		process.exitCode = error instanceof UsageError ? 2 : 1;
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
