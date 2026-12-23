import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
	FullConfig,
	Reporter,
	Suite,
	TestCase,
	TestResult,
} from "@playwright/test/reporter";

// The type of the test annotations holding a scene's checks.
export const CHECK_ANNOTATION = "check";

type SceneImage = { view: string; shot: string; path: string };

type SceneEntry = {
	// `<file>/<scene>`, also the images' directory.
	name: string;
	checks: string[];
	images: SceneImage[];
	// Views the scene failed in, whose images are missing or incomplete.
	failures: { view: string; message: string }[];
};

function sceneOf(test: TestCase): SceneEntry {
	// The root, the project, the file, the scene and the view.
	const [, , file = "", scene = ""] = test.titlePath();
	return {
		name: `${basename(file, ".visual.ts")}/${scene}`,
		checks: test.annotations.flatMap(({ type, description }) =>
			type === CHECK_ANNOTATION && description !== undefined
				? [description]
				: [],
		),
		images: [],
		failures: [],
	};
}

// Writes the images the scenes took and what to look for in them, for agents
// (`index.json`, with absolute paths) and people (`index.html`). Only the
// scenes of the run are listed.
export default class SceneReporter implements Reporter {
	#outputDir = "";
	#suite: Suite | undefined;
	readonly #images = new Map<TestCase, SceneImage[]>();

	printsToStdio(): boolean {
		return false;
	}

	onBegin(config: FullConfig, suite: Suite): void {
		this.#outputDir = config.projects[0]?.outputDir ?? "";
		this.#suite = suite;
	}

	onTestEnd(test: TestCase, result: TestResult): void {
		const { name } = sceneOf(test);
		const images = result.attachments.flatMap((attachment) => {
			const { name: shot, body, contentType } = attachment;
			if (body === undefined || contentType !== "image/png") return [];
			const file = shot === "" ? test.title : `${test.title}.${shot}`;
			const path = join(this.#outputDir, name, `${file}.png`);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, body);
			return [{ view: test.title, shot, path }];
		});
		this.#images.set(test, images);
	}

	onEnd(): void {
		const scenes = new Map<string, SceneEntry>();
		for (const test of this.#suite?.allTests() ?? []) {
			const result = test.results.at(-1);
			if (result === undefined) continue;
			const entry = sceneOf(test);
			const scene = scenes.get(entry.name) ?? entry;
			scenes.set(entry.name, scene);
			scene.images.push(...(this.#images.get(test) ?? []));
			if (result.status !== "passed") {
				const message = result.error?.message ?? result.status;
				scene.failures.push({
					view: test.title,
					message: stripVTControlCharacters(message),
				});
			}
		}
		// Nothing has run, as with `--list`.
		if (scenes.size === 0) return;
		const list = [...scenes.values()];
		const json = join(this.#outputDir, "index.json");
		const html = join(this.#outputDir, "index.html");
		mkdirSync(this.#outputDir, { recursive: true });
		writeFileSync(json, `${JSON.stringify({ scenes: list }, null, "\t")}\n`);
		writeFileSync(html, page(list, this.#outputDir));
		console.log(`\nScenes to review: ${json}\nFor people: ${html}`);
	}
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll('"', "&quot;");
}

function page(scenes: readonly SceneEntry[], outputDir: string): string {
	const links = scenes.map(
		({ name }) => `<a href="#${escapeHtml(name)}">${escapeHtml(name)}</a>`,
	);
	const sections = scenes.map((scene) => {
		const shots = [...new Set(scene.images.map((image) => image.shot))];
		const rows = shots.map((shot) => {
			const figures = scene.images
				.filter((image) => image.shot === shot)
				.map(({ view, path }) => {
					const src = escapeHtml(encodeURI(relative(outputDir, path)));
					return `<figure><a href="${src}"><img src="${src}" alt="" loading="lazy"></a><figcaption>${escapeHtml(view)}</figcaption></figure>`;
				});
			const title = shot === "" ? "" : `<h3>${escapeHtml(shot)}</h3>`;
			return `${title}<div class="row">${figures.join("")}</div>`;
		});
		return `<section id="${escapeHtml(scene.name)}">
<h2>${escapeHtml(scene.name)}</h2>
<ul>${scene.checks.map((check) => `<li>${escapeHtml(check)}</li>`).join("")}</ul>
${scene.failures.map(({ view, message }) => `<pre>${escapeHtml(`${view}: ${message}`)}</pre>`).join("")}
${rows.join("\n")}
</section>`;
	});
	return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Visual review</title>
<style>
	body { margin: 1.5rem; background: #ddd; color: #222; font: 14px/1.5 system-ui, sans-serif; }
	nav { display: flex; flex-wrap: wrap; gap: 0 1rem; }
	section { margin-top: 2.5rem; }
	h2 { margin: 0; font-size: 1.25rem; }
	h3 { margin: 1rem 0 0; font-size: 1rem; }
	ul { margin: 0.25rem 0; }
	pre { padding: 0.5rem; background: #fdd; white-space: pre-wrap; }
	.row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 1rem; margin-top: 0.5rem; }
	figure { margin: 0; }
	img { display: block; max-width: 100%; max-height: 26rem; border: 1px solid #aaa; }
</style>
<h1>Visual review</h1>
<nav>${links.join("")}</nav>
${sections.join("\n")}
</html>
`;
}
