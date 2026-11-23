import { describe, expect, it } from "vitest";
import { CliError, parseCliArgs } from "./cli.ts";

describe("parseCliArgs", () => {
	it("parses the data directory, port and flags", () => {
		expect(parseCliArgs([])).toEqual({ dev: false, help: false });
		expect(
			parseCliArgs(["--data-dir", "/tmp/caw", "--port", "9000", "--dev"]),
		).toEqual({ dataDir: "/tmp/caw", port: 9000, dev: true, help: false });
		expect(parseCliArgs(["--port=0"])).toMatchObject({ port: 0 });
		expect(parseCliArgs(["-h"])).toMatchObject({ help: true });
	});

	it("rejects invalid arguments", () => {
		for (const args of [
			["--port", "abc"],
			["--port", "-1"],
			["--port", "65536"],
			["--port", "1.5"],
			["--data-dir", ""],
			["--unknown"],
			["positional"],
			["--port"],
		]) {
			expect(() => parseCliArgs(args), args.join(" ")).toThrow(CliError);
		}
	});
});
