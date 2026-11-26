# CLAUDE.md

## Package layout

pnpm workspace monorepo. Packages reference each other's TypeScript sources directly (each `package.json` `exports` points at `./src/index.ts`); there is no build step between packages.

- `packages/core` (`@caw/core`): domain logic, independent of HTTP. `@caw/core/settings` is a Node-independent subpath (Zod schemas, JSON Merge Patch and preset helpers shared with the web package); keep it free of `node:` imports.
- `packages/server` (`@caw/server`): Hono HTTP API with routes defined by `@hono/zod-openapi` (`src/routes`, schemas in `src/schemas.ts`). Exports `createApp` / `createApiApp`, `startServer` and `AppType` (for the Hono RPC client). `src/main.ts` starts the Node server on 127.0.0.1 (`--data-dir`, `--port`; default port from `config.json`, then 8787). Route tests use `createTestContext()` in `src/test-helpers.ts` (in-memory DB, a `ConfigStore` in a temporary data directory, mocked adapter, `app.request`; pass `app: { fetch }` to mock model list requests and `tools` to give the runner a test tool registry). Schemas imported from `@caw/core` lack `.openapi()` at runtime (zod copies methods at creation), so only call it on schemas built in the server package.
- `packages/web` (`@caw/web`): Vite + React SPA. The dev server proxies `/api` to `http://localhost:8787` through `apiProxy` (`dev-proxy.ts`), which rewrites the `Origin` of same-origin requests to the API server's own so the API keeps its strict Origin check whatever port Vite runs on. Routes are code-based TanStack Router definitions in `src/router.tsx` (page components in `src/routes`, the sidebar layout in `src/components/layout`). Search params are validated by each route's `validateSearch` (validators in `src/lib`, e.g. `validateConversationSearch` in `conversation-search.ts`), but `useSearch()` keeps unvalidated URL keys and values next to the validated ones, so pages read the search through `useSearch({ select: <validator> })`. Data fetching uses TanStack Query (`src/lib/query.ts`; mutation errors are shown as toasts unless `meta.suppressErrorToast` is set). Call the API through `apiCall(client....)` from `src/lib/api.ts`: `client` is `hc<AppType>` (type-only import from `@caw/server`) and `apiCall` returns the typed success body or throws `ApiError` (`status`, `code`, `message`, `details`) built from the error envelope. Markdown is rendered by `src/components/markdown` (react-markdown + Shiki, grammars loaded lazily from a fixed list in `highlighter.ts`). Query keys and options live in `src/lib/queries.ts`; API response types are inferred from the client in `src/lib/api-types.ts`. Chat logic that can be pure is kept in `src/lib` (`visiblePath` for the displayed branch, `leafAfterSwitch` for sibling switching, request bodies such as `editMessageBody` / `regenerateBody` in `chat-api.ts`, where "Regenerate" sends the reply's snapshot settings as a patch against the parent's effective settings (`sameSettingsRegenerateBody`), `isSubmitKey`, `applyGenerationEvent` for SSE payloads). Message menu items are built by `messageActions` in `src/components/chat/message-actions.ts`. Generation settings are edited with `GenerationSettingsEditor` (`src/components/settings`; shared by the composer, "Regenerate with changes" and the preset page, with `useSettingsDraft` holding the form): it edits the text state of `src/lib/settings-form.ts` (`formFromSettings` / `settingsFromForm`, where empty text means unset), and changes are sent as JSON Merge Patches from `settingsPatch` against the server's effective settings for the position (`effectiveSettingsQuery`). Settings in API responses are parsed with the `@caw/core/settings` schemas inside the query functions so that they can be passed to its helpers. The generation details are `GenerationDetails` (`src/components/generations`; Overview, Input, Output and Raw data tabs, Input and Raw data fetched when their tab is opened, Output showing the snapshot's `output` parts as plain text (`output` is null while running and for generations recorded before outputs were stored), a running generation's snapshot refetched until it finishes), shown both on the lazy `/generations/$generationId` page (`src/routes/generation.tsx`) and in `GenerationDetailsSheet` opened from the message menu; its pure display helpers are in `src/lib/generation-details.ts`. The lazy `/generations` page (`src/routes/generations.tsx`, linked from the sidebar and the conversation header) lists generations across conversations with `generationListQuery` (an infinite query refetched while a listed generation is running); its filters live in the URL search, validated by `validateGenerationListSearch` in `src/lib/generation-list.ts`. Rows open the details page with `generationListSearch` in the history state, so its back link returns to the list with the same filters. The settings dialog and the generation details sheet are lazy-loaded (`src/components/settings/lazy.ts`). The settings pages (`src/routes/settings`: providers, presets, general, trash) are lazy routes. The provider form is `src/lib/provider-form.ts` (`providerRequests` builds the secret and provider requests per API key source); a directly entered key stays in component state and must never reach a query or mutation cache, so that dialog saves without `useMutation`. `ConfigBanner` in the layout polls `GET /api/config/status`, and `refreshConfigStatusOn` refreshes it when a change fails with `config_invalid`. Generation progress is received through `subscribeGeneration` (`src/lib/generation-stream.ts`, an EventSource wrapper that closes on terminal events); jsdom has no EventSource, so tests `vi.mock` that module. The conversation route is lazy-loaded (it pulls in the Markdown renderer) and React is split into its own chunk to keep the entry chunk under Vite's size warning. Tests run in jsdom with Testing Library (`src/test-setup.ts`); `src/test-utils.tsx` provides `mockApi` (stubs `fetch` with per-route handlers; a handler returning `undefined` answers 204) and `renderApp` (renders the router at a path).

The SQLite layer lives in `packages/core/src/db` (better-sqlite3 + Drizzle). After editing `schema.ts`, run `pnpm --filter @caw/core db:generate --name <change>` and commit the generated files in `packages/core/migrations` (excluded from Biome; never edit them by hand). Tests must use `openMemoryDatabase()` or a temp `dataDir`.

LLM calls go through `packages/core/src/llm` (`streamLlm`, `listModels`). Keep AI SDK types inside that directory; its public API uses the package's own types. Tests must not hit the network: pass a mock `fetch` (see `src/llm/test-helpers.ts` for SSE fixtures).

Generation jobs and event delivery live in `packages/core/src/generation` (`GenerationRunner`). A reply runs in steps (one LLM call each, then the tool calls it made, run in parallel); every part goes into the one assistant message, and `generations.steps` / per-step `generation_raw` rows record the steps. The runner takes `tools` (a registry, default `defaultToolRegistry`) and `toolFetch`. Tests drive it with the hand-controlled adapter in `src/generation/test-helpers.ts` (`mockLlm`, also exported as `@caw/core/testing`; `stream.toolCall()` emits calls), a test registry built with `createToolRegistry`, and fake timers for the flush interval and event retention.

Tools the model can call live in `packages/core/src/tools` (`defineTool`, `createToolRegistry`, `defaultToolRegistry`). Each tool gets a `ToolContext` (`signal`, `saveBlob`, `fetch`, `now`); production code passes `defaultToolFetch`, which refuses private and local destinations at connection time. Tests pass `testToolContext()` from `src/tools/test-helpers.ts` with a mock `fetch`, or `createGuardedFetch({ resolve })` with a fake resolver. `web_fetch` loads jsdom lazily (`web-fetch/article.ts`); keep it out of the static import graph so server startup stays fast.

Tooling lives at the root: `tsconfig.base.json` (extended by every package), `biome.json`, `vitest.config.ts` (runs every package as a Vitest project).

## Styling (web)

Tailwind CSS v4. Design tokens (colors, radius, fonts, font sizes, spacing) are defined in `packages/web/src/index.css`; the default color palette is disabled.

- Use token values only (`bg-primary`, `text-muted-foreground`, `rounded-md`, `text-sm`). If a value is missing, add a token to `index.css` rather than hard-coding it. Dark mode swaps token values, so components should not need `dark:` variants.
- Build UI from the primitives in `src/components/ui/` (shadcn/ui, adapted to the tokens). Do not use raw `<button>`, `<input>`, `<textarea>` or `<select>` outside that directory.
- Add shadcn/ui components with `pnpm exec shadcn add <name>` in `packages/web`. The CLI is a dev dependency (its `shadcn/tailwind.css` provides the `data-open:`-style variants), and `components.json` resolves its `#/` aliases through the `imports` field of `package.json`. Then run `pnpm exec biome check --write --unsafe packages/web`, rewrite `#/components/ui/...` imports to relative paths, and replace values outside the tokens (e.g. `bg-black/10` became `bg-overlay`). Class merging uses the `cn` package (`import { cn } from "cn"`).
- Arbitrary values (`p-[13px]`, `[&_svg]:size-4`, `p-(--gap)`) are forbidden outside `src/components/ui/`.

`pnpm lint` runs `check:styles` (`packages/web/scripts/check-styles.ts`), which enforces the last two rules, and Biome sorts Tailwind classes (`useTailwindSortedClasses`; apply with `pnpm exec biome check --write --unsafe`).

## Verification

Run before considering a change done:

```sh
pnpm lint && pnpm typecheck && pnpm test
```

For web changes also run `pnpm --filter @caw/web build`.

`pnpm format` applies Biome formatting. `pnpm exec biome check --write .` also applies safe lint fixes (e.g. import extensions and import sorting).

## TypeScript rules

The server runs with Node's built-in type stripping (`node src/main.ts`), not a transpiler. Therefore:

- Use erasable syntax only (`erasableSyntaxOnly` is on): no `enum`, `namespace` with runtime code, parameter properties, or `import x = require()`.
- Relative imports must use the explicit `.ts` / `.tsx` extension (`import { app } from "./app.ts"`). Biome's `useImportExtensions` enforces this.
- Do not use tsconfig `paths`; refer to other packages by their workspace package name.
- Use `import type` for type-only imports (`verbatimModuleSyntax` is on).

Do not use `node --watch` (or `pnpm dev`) for automated verification; prefer tests or a one-shot `node src/main.ts`.
