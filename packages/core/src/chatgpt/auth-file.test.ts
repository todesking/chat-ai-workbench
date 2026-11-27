import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChatGptAccount, ChatGptAuthFile } from "./auth-file.ts";

let tmp: string;
let path: string;
let warnings: string[];
const logger = { warn: (message: string) => warnings.push(message) };

const signedIn: ChatGptAccount = {
	clientId: "oaiapp_1",
	subject: "user-1",
	email: "a@example.com",
	idToken: "id-token-value",
	accessToken: "access-token-value",
	refreshToken: "refresh-token-value",
	expiresAt: 1_000,
	earliestRefreshAt: 500,
	scopes: ["openid"],
	savedAt: 100,
	status: "signed-in",
};

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-chatgpt-auth-"));
	path = join(tmp, "chatgpt-auth.json");
	warnings = [];
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("ChatGptAuthFile", () => {
	it("reads a missing file as empty", () => {
		expect(new ChatGptAuthFile(path, logger).read()).toEqual({
			providers: {},
		});
	});

	it("creates the host id once and keeps it", () => {
		const file = new ChatGptAuthFile(path, logger);
		const hostId = file.hostId();
		expect(hostId).toMatch(
			/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		file.set("chatgpt", signedIn);
		file.delete("chatgpt");
		expect(file.hostId()).toBe(hostId);
		expect(new ChatGptAuthFile(path, logger).hostId()).toBe(hostId);
		expect(JSON.parse(readFileSync(path, "utf8")).hostId).toBe(hostId);
	});

	it("stores accounts with mode 600 and restores it on write", () => {
		writeFileSync(path, '{"providers":{}}');
		chmodSync(path, 0o644);
		const file = new ChatGptAuthFile(path, logger);
		file.set("chatgpt", signedIn);
		file.set("other", { clientId: "oaiapp_2", email: "b@example.com" });
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("644");
		expect(file.get("chatgpt")).toEqual(signedIn);
		expect(file.get("other")).toEqual({
			clientId: "oaiapp_2",
			email: "b@example.com",
		});
		expect(file.get("toString")).toBeUndefined();
		expect(file.delete("chatgpt")).toBe(true);
		expect(file.delete("chatgpt")).toBe(false);
		expect(Object.keys(file.read().providers)).toEqual(["other"]);
	});

	it("treats invalid files as empty and warns without quoting the content", () => {
		const file = new ChatGptAuthFile(path, logger);
		writeFileSync(path, `{"providers": 'refresh-token-value'}`, {
			mode: 0o600,
		});
		expect(file.read()).toEqual({ providers: {} });
		expect(file.get("chatgpt")).toBeUndefined();
		expect(warnings).toHaveLength(1);
		writeFileSync(
			path,
			JSON.stringify({
				providers: { chatgpt: { ...signedIn, accessToken: 1 } },
			}),
		);
		expect(file.read()).toEqual({ providers: {} });
		writeFileSync(
			path,
			JSON.stringify({
				providers: {
					chatgpt: {
						clientId: "oaiapp_1",
						refreshToken: "refresh-token-value",
					},
				},
			}),
		);
		expect(file.read()).toEqual({ providers: {} });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(path);
		for (const warning of warnings) {
			expect(warning).not.toContain("token-value");
		}
	});

	it("overwrites an invalid file on the next write", () => {
		writeFileSync(path, "{", { mode: 0o600 });
		const file = new ChatGptAuthFile(path, logger);
		file.set("chatgpt", { clientId: "oaiapp_1" });
		expect(file.read().providers).toEqual({
			chatgpt: { clientId: "oaiapp_1" },
		});
	});
});
