// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSource, checkStyles } from "./check-styles.ts";

const SCRIPT = join(import.meta.dirname, "check-styles.ts");

describe("checkSource", () => {
	it("detects arbitrary value classes", () => {
		const source = [
			'export const A = () => <div className="flex p-[13px]" />;',
			"const b = cn(`text-sm [&_svg]:size-4`, 'data-[state=open]:bg-accent');",
			'const c = "gap-(--my-gap) bg-[#fff]/50";',
		].join("\n");
		const found = checkSource("src/a.tsx", source).map((v) => [
			v.line,
			v.column,
			v.text,
		]);
		expect(found).toEqual([
			[1, 45, "p-[13px]"],
			[2, 23, "[&_svg]:size-4"],
			[2, 41, "data-[state=open]:bg-accent"],
			[3, 12, "gap-(--my-gap)"],
			[3, 27, "bg-[#fff]/50"],
		]);
	});

	it.each([
		"[&_svg:not([class*='size-'])]:size-4",
		"[&_[data-slot]]:p-2",
		"[&>[data-slot=x]]:hidden",
		"[&:has([data-x])]:p-2",
		"md:[&_[data-slot]]:p-2",
		"[.dark_&]:p-2",
		"[@media(min-width:600px)]:p-2",
		"![mask-type:alpha]",
		"[mask-type:alpha]",
		"[--gap:3px]",
		"*:[a]:underline",
		"**:[a]:underline",
		"text-sm/[17px]",
		"bg-primary/[0.37]",
		"bg-primary/(--alpha)",
		"text-sm/(--lh)",
		"@[600px]:p-2",
		"@max-[400px]:p-2",
		"@min-[400px]:p-2",
		"max-[600px]:p-2",
		"min-[600px]:p-2",
		"data-[state=open]:p-2",
		"aria-[sort=ascending]:p-2",
		"supports-[display:grid]:grid",
		"group-[.is-open]:p-2",
		"group-data-[state=open]/item:p-2",
		"peer-[:checked]:p-2",
		"has-[>svg]:p-2",
		"not-[:first-child]:p-2",
		"nth-[3n+1]:p-2",
		"in-[.x]:p-2",
		"-mt-[3px]",
		"p-[3px]!",
		"!p-[3px]",
		"h-[calc(100%-1px)]",
		"bg-(color:--brand)",
		"hover:p-(--gap)",
		"@min-(--bp):p-2",
		"p-(--gap,4px)",
		"bg-(--x,red)",
		"p-(length:--x,4px)",
		"[--gap2:3px]",
		"[--myVar:3px]",
		"[--gap_x:3px]",
	])("detects %s", (token) => {
		const source = `export const A = () => <div className="flex ${token}" />;`;
		expect(checkSource("src/a.tsx", source).map((v) => v.text)).toEqual([
			token,
		]);
	});

	it("allows named groups, peers and container queries", () => {
		const source = [
			'const a = "group/item group-hover/item:p-2 peer/name peer-checked/name:bg-accent";',
			'const b = "@container/main @lg:p-2 @max-md:hidden data-open:p-2 nth-3:p-2 *:p-2 p-2!";',
			'const c = "bg-primary/50 text-sm/6 w-1/2 has-data-open:p-2";',
		].join("\n");
		expect(checkSource("src/a.tsx", source)).toEqual([]);
	});

	it("ignores ordinary code and token classes", () => {
		const source = [
			"const [value, setValue] = useState(items[0]);",
			'const d = <div className="flex gap-2 bg-primary/50 p-4 md:px-6" />;',
			'const e = "Index [0] of list";',
			'const f = "See [the docs](https://example.com) and [note]";',
			'const g = "[Note: x] and (see --flag)";',
			"type T = { [key: string]: Foo['bar'] };",
		].join("\n");
		expect(checkSource("src/b.tsx", source)).toEqual([]);
	});

	it("detects raw form elements outside components/ui", () => {
		const source = [
			"export const F = () => (",
			"\t<form>",
			'\t\t<button type="button">Go</button>',
			"\t\t<input value={v} />",
			"\t\t<textarea\n\t\t\trows={3}\n\t\t/>",
			"\t\t<select><option /></select>",
			"\t\t<Button>ok</Button>",
			"\t</form>",
			");",
		].join("\n");
		const found = checkSource("src/routes/f.tsx", source).map((v) => [
			v.line,
			v.text,
		]);
		expect(found).toEqual([
			[3, "<button"],
			[4, "<input"],
			[5, "<textarea"],
			[8, "<select"],
		]);
	});

	it("allows both inside components/ui", () => {
		const source =
			'export const Button = () => <button className="h-[calc(100%-1px)]" />;';
		expect(checkSource("src/components/ui/button.tsx", source)).toEqual([]);
	});
});

describe("check-styles CLI", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "check-styles-"));
		mkdirSync(join(dir, "components", "ui"), { recursive: true });
		writeFileSync(
			join(dir, "components", "ui", "button.tsx"),
			'export const Button = () => <button className="w-[3px]" />;\n',
		);
		writeFileSync(
			join(dir, "ok.tsx"),
			'export const Ok = () => <div className="flex p-4" />;\n',
		);
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function run(): { status: number | null; stderr: string } {
		return spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
	}

	it("passes a clean tree", () => {
		expect(checkStyles(dir)).toEqual([]);
		expect(run().status).toBe(0);
	});

	it("fails on an arbitrary value class and a raw button", () => {
		writeFileSync(
			join(dir, "bad.tsx"),
			'export const Bad = () => <button className="p-[13px]">x</button>;\n',
		);
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("bad.tsx:1:45: arbitrary value class");
		expect(result.stderr).toContain("p-[13px]");
		expect(result.stderr).toContain("bad.tsx:1:26: raw form element");
		expect(result.stderr).toContain("2 violation(s)");
	});
});
