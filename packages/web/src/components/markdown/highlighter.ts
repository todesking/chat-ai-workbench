import type { Root } from "hast";
import type { HighlighterCore, LanguageRegistration } from "shiki/core";

type LanguageModule = { default: LanguageRegistration[] };

// Only these grammars are bundled, each as its own lazily loaded chunk.
const LANGUAGES: Record<string, () => Promise<LanguageModule>> = {
	bash: () => import("shiki/langs/bash.mjs"),
	c: () => import("shiki/langs/c.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	javascript: () => import("shiki/langs/javascript.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	typescript: () => import("shiki/langs/typescript.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
};

const ALIASES: Record<string, string> = {
	cjs: "javascript",
	js: "javascript",
	md: "markdown",
	mjs: "javascript",
	py: "python",
	rs: "rust",
	sh: "bash",
	shell: "bash",
	ts: "typescript",
	yml: "yaml",
	zsh: "bash",
};

export const THEMES = { light: "github-light", dark: "github-dark" } as const;

export function resolveLanguage(lang: string | undefined): string | undefined {
	if (lang === undefined) return undefined;
	const name = lang.toLowerCase();
	const resolved = ALIASES[name] ?? name;
	return resolved in LANGUAGES ? resolved : undefined;
}

let highlighter: Promise<HighlighterCore> | undefined;
const loadedLanguages = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
	highlighter ??= (async () => {
		const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
			await Promise.all([
				import("shiki/core"),
				import("shiki/engine/javascript"),
			]);
		return createHighlighterCore({
			themes: [
				import("shiki/themes/github-light.mjs"),
				import("shiki/themes/github-dark.mjs"),
			],
			langs: [],
			engine: createJavaScriptRegexEngine(),
		});
	})();
	return highlighter;
}

// Resolves once `lang` (a name returned by resolveLanguage) can be highlighted.
export async function loadHighlighter(lang: string): Promise<HighlighterCore> {
	const instance = await getHighlighter();
	let loading = loadedLanguages.get(lang);
	if (loading === undefined) {
		const loader = LANGUAGES[lang];
		if (loader === undefined) throw new Error(`Unsupported language: ${lang}`);
		loading = loader().then((module) => instance.loadLanguage(module.default));
		loadedLanguages.set(lang, loading);
	}
	await loading;
	return instance;
}

export function highlightToHast(
	instance: HighlighterCore,
	code: string,
	lang: string,
): Root {
	return instance.codeToHast(code, {
		lang,
		themes: THEMES,
		defaultColor: false,
	});
}
