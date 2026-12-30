import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config, ProviderConfig } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lockDataDir } from "../src/data-dir-lock.ts";
import {
	bodyOf,
	type MockResponse,
	mockFetch,
	sseChunks,
} from "../src/llm/test-helpers.ts";
import {
	citationConversation,
	citationInstructions,
} from "./citation-conversations.ts";
import { scoreCitations, writeMarker } from "./score-citations.ts";
import {
	parseCliArgs,
	type TryCitationsOptions,
	tryCitations,
	UsageError,
} from "./try-citations.ts";

const KEY = "sk-secret-0123456789";
const HEADER_TOKEN = "header-token-987654";

const local: ProviderConfig = {
	type: "openai-compatible",
	baseURL: "http://llm.test/v1",
	headers: { "x-token": `Bearer ${HEADER_TOKEN}` },
	apiKey: { env: "TEST_KEY" },
};

const options: TryCitationsOptions = {
	provider: "local",
	model: "model-1",
	form: "marker",
	runs: 1,
};

function reply(text: string): MockResponse {
	const chunk = (delta: object, finish_reason: string | null) => ({
		data: {
			id: "chatcmpl-1",
			object: "chat.completion.chunk",
			created: 1_700_000_000,
			model: "model-1",
			choices: [{ index: 0, delta, finish_reason }],
		},
	});
	return {
		kind: "stream",
		chunks: sseChunks([
			chunk({ role: "assistant", content: text.slice(0, 5) }, null),
			chunk({ content: text.slice(5) }, null),
			chunk({}, "stop"),
			{ data: "[DONE]" },
		]),
	};
}

function failure(status: number, message: string): MockResponse {
	return {
		kind: "body",
		status,
		body: JSON.stringify({ error: { message, type: "error" } }),
	};
}

describe("parseCliArgs", () => {
	it("fills in the defaults", () => {
		expect(parseCliArgs(["--provider", "p", "--model", "m"])).toEqual({
			provider: "p",
			model: "m",
			form: "marker",
			runs: 3,
		});
	});

	it("reads every option", () => {
		const args =
			"--provider p --model m --form bracket --runs 12 --data-dir /data";
		expect(parseCliArgs(args.split(" "))).toEqual({
			provider: "p",
			model: "m",
			form: "bracket",
			runs: 12,
			dataDir: "/data",
		});
		expect(parseCliArgs(["--help"])).toBe("help");
	});

	it.each([
		["no provider", ["--model", "m"]],
		["no model", ["--provider", "p"]],
		["an unknown form", ["--provider", "p", "--model", "m", "--form", "x"]],
		["no runs", ["--provider", "p", "--model", "m", "--runs", "0"]],
		[
			"runs that are no number",
			["--provider", "p", "--model", "m", "--runs=a"],
		],
		["an empty data directory", ["--provider=p", "--model=m", "--data-dir="]],
		["an unknown option", ["--provider", "p", "--model", "m", "--other"]],
	])("rejects %s", (_, args) => {
		expect(() => parseCliArgs(args)).toThrow(UsageError);
	});
});

describe("citationConversation", () => {
	it.each(["marker", "bracket"] as const)(
		"gives each source its marker in the %s form",
		async (form) => {
			for (const topic of ["ja", "en"] as const) {
				const { messages, loadBlob, sourceIds } = citationConversation(
					topic,
					form,
				);
				const bodies = messages
					.flatMap((message) => message.content)
					.flatMap((part) =>
						part.type === "tool-result" && part.body !== undefined
							? [part.body.blobHash]
							: [],
					);
				const texts = await Promise.all(bodies.map((id) => loadBlob(id)));
				const text = texts.map((t) => new TextDecoder().decode(t)).join("\n");
				expect(sourceIds).toHaveLength(4);
				for (const id of sourceIds) {
					expect(
						text.split(`Citation Marker: ${writeMarker(form, id)}`),
					).toHaveLength(2);
				}
				expect(scoreCitations(text, form, sourceIds)).toMatchObject({
					valid: 4,
					unknown: 0,
					malformed: 0,
					bare: 0,
				});
			}
		},
	);

	it("describes the brackets in the bracket form only", () => {
		expect(citationInstructions("marker")).not.toContain("【");
		expect(citationInstructions("bracket")).toMatch(
			/【 and 】.*\n<\/citations>$/,
		);
	});
});

describe("tryCitations", () => {
	let dataDir: string;
	let printed: string[];

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "caw-try-citations-"));
		printed = [];
	});

	afterEach(() => {
		rmSync(dataDir, { recursive: true, force: true });
	});

	function writeConfig(providers: Config["providers"]) {
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({ providers, presets: [] }),
		);
	}

	function run(
		responses: MockResponse[],
		overrides: Partial<TryCitationsOptions> = {},
	) {
		const { fetch, calls } = mockFetch(responses);
		const result = tryCitations(
			{ ...options, dataDir, ...overrides },
			{
				print: (text) => printed.push(text),
				env: { TEST_KEY: KEY },
				fetch,
				retry: { maxRetries: 0 },
			},
		);
		return { result, calls };
	}

	it("asks both questions and prints each reply and the totals", async () => {
		writeConfig({ local });
		const { result, calls } = run(
			[
				reply(`One.${writeMarker("marker", "turn0search0")}`),
				reply(`Two.${writeMarker("marker", "turn9search9")} turn1url0`),
				reply("Three."),
				reply("Four."),
			],
			{ runs: 2 },
		);
		expect(await result).toBe(true);
		expect(calls).toHaveLength(4);
		const output = printed.join("\n");
		expect(output).toContain("One.⟦turn0search0⟧");
		expect(output).toContain("Two.⟦turn9search9⟧ turn1url0");
		expect(printed.at(-1)).toContain(
			"all: 4 replies: valid 1, unknown source 1, malformed 0, bare id 1, in code or bold 0",
		);
		expect(output).not.toContain(KEY);
	});

	it("sends the instructions, the tool results and the tools, not to be called", async () => {
		writeConfig({ local });
		const { result, calls } = run([reply("a"), reply("b")], {
			form: "bracket",
		});
		await result;
		expect(bodyOf(calls)).toMatchObject({
			model: "model-1",
			messages: [
				{ role: "system", content: citationInstructions("bracket") },
				{ role: "user" },
				{ role: "assistant" },
				{
					role: "tool",
					content: expect.stringContaining("Citation Marker: 【turn0search2】"),
				},
				{ role: "assistant" },
				{
					role: "tool",
					content: expect.stringContaining("Citation Marker: 【turn1url0】"),
				},
			],
			tools: [
				{ function: { name: "kagi_search" } },
				{ function: { name: "web_fetch" } },
			],
			tool_choice: "none",
		});
	});

	it("goes on after an error that may pass, without the secrets in it", async () => {
		writeConfig({ local });
		const { result, calls } = run(
			[
				failure(500, `Failed for ${KEY} and ${HEADER_TOKEN}`),
				reply("a"),
				reply("b"),
				reply("c"),
			],
			{ runs: 2 },
		);
		expect(await result).toBe(false);
		expect(calls).toHaveLength(4);
		const output = printed.join("\n");
		expect(output).toContain(
			"server_error (HTTP 500): Failed for [REDACTED] and [REDACTED]",
		);
		expect(output).toContain("all: 3 replies (1 failed)");
		expect(output).not.toContain(KEY);
		expect(output).not.toContain(HEADER_TOKEN);
	});

	it("stops after a rejected key, without the provider's message", async () => {
		writeConfig({ local });
		const { result, calls } = run(
			Array.from({ length: 3 }, () => failure(401, "Bad key sk-s...6789")),
			{ runs: 5 },
		);
		expect(await result).toBe(false);
		expect(calls).toHaveLength(3);
		const output = printed.join("\n");
		expect(output).toContain("failed: authentication_failed (HTTP 401)");
		expect(output).toContain("7 not sent because of an error");
		expect(output).not.toContain("6789");
	});

	it("does not run while a server uses the data directory", async () => {
		writeConfig({ local });
		const lock = lockDataDir(dataDir);
		try {
			const { result, calls } = run([]);
			await expect(result).rejects.toThrow("already using the data directory");
			expect(calls).toHaveLength(0);
		} finally {
			lock.release();
		}
	});

	it("lets go of the data directory when it fails", async () => {
		writeConfig({ local });
		await expect(run([], { provider: "none" }).result).rejects.toThrow(
			"No provider none in config.json, which has: local",
		);
		lockDataDir(dataDir).release();
	});

	it("creates nothing in a directory without a config.json", async () => {
		await expect(run([]).result).rejects.toThrow("No config.json");
		expect(existsSync(join(dataDir, "server.lock"))).toBe(false);
	});

	it("does not quote an invalid config.json", async () => {
		writeFileSync(join(dataDir, "config.json"), `{"token": ${KEY}`);
		await expect(run([]).result).rejects.toThrow(
			/config\.json cannot be used \(parse error\)$/,
		);
	});

	it("does not show the command of a key that fails", async () => {
		writeConfig({
			local: {
				...local,
				apiKey: {
					command: [
						process.execPath,
						"-e",
						`console.error("${KEY}"); process.exit(1)`,
					],
				},
			},
		});
		await expect(run([]).result).rejects.toThrow(
			/^The command for the API key failed \(command-failed\)$/,
		);
	});
});

describe("the command", () => {
	function command(...args: string[]) {
		const script = join(import.meta.dirname, "try-citations.ts");
		return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
	}

	it("runs with Node and shows how it is used", () => {
		const help = command("--help");
		expect(help.status).toBe(0);
		expect(help.stdout).toContain("Usage:");
		const wrong = command("--model", "m");
		expect(wrong.status).toBe(2);
		expect(wrong.stderr).toContain("--provider is required");
	});
});
