# CLAUDE.md

This file is loaded into every session, so it holds only the rules that any change may need. The rules of one package are in its own `packages/<name>/CLAUDE.md`, loaded once a file of that package is read or edited; read it before planning a change there.

Do not describe features, modules or functions in these files: the code tells how things work. Write what only those who touch a piece of code must know as a short comment there. Add a rule only if someone would break something without it, and fix or remove what a change makes wrong. `pnpm lint` fails when a file outgrows its limit (`scripts/check-claude-md.mjs`); remove something then instead of raising it.

## Package layout

pnpm workspace monorepo. Packages reference each other's TypeScript sources directly (each `package.json` `exports` points at `./src/index.ts`); there is no build step between packages.

- `packages/shared` (`@caw/shared`): the schemas, types and pure helpers that the web package shares with the others. Independent of Node, depends only on `zod`.
- `packages/core` (`@caw/core`): domain logic, independent of HTTP: database, config, LLM calls, generation jobs, tools, projects. It does not re-export `@caw/shared`.
- `packages/server` (`@caw/server`): Hono HTTP API and the server process (`src/main.ts`).
- `packages/web` (`@caw/web`): Vite + React SPA. It uses the API through the Hono RPC client and imports only types from `@caw/server`.
- `packages/e2e` (`@caw/e2e`): Playwright E2E tests, and the scenes for visual review.

Tooling lives at the root: `tsconfig.base.json` (extended by every package), `biome.json`, `vitest.config.ts` (runs every package but `packages/e2e` as a Vitest project).

Rules across packages:

- Shapes that cross a process or persistence boundary (the DB's JSON columns, `config.json`, request and response bodies, SSE, error codes) are defined once, in `@caw/shared`. A shape used only inside one module stays in that module.
- Put what several features use in a place that depends on none of them (`packages/core/src` itself, `components/common` in the web package), not in the directory of the feature that used it first.
- An operation that changes what the web app shows publishes an `AppEvent` after the change has been written, from the operation's entry point (`packages/core/src/operations`, `GenerationRunner`, `Providers`, `ChatGptAuth`) and never from the functions in `packages/core/src/db`. The web app refreshes from these events instead of polling.
- API keys and tokens must never appear in errors, logs, API responses, tool results or client caches.
- Unit tests must not reach the network: pass a mock `fetch`.

## Verification

Run before considering a change done:

```sh
pnpm lint && pnpm typecheck && pnpm test
```

For web changes also run `pnpm --filter @caw/web build`, then `pnpm e2e` where Chromium is installed. When the look changes, follow "Visual review" in `packages/e2e/CLAUDE.md`, which is not loaded by itself then: read it. Read it before writing E2E tests too.

When something about a change is still not verified automatically, choose the first of these means that can verify it; never pass something down the list that a means above it can check:

1. Unit tests and jsdom tests.
2. E2E tests, written in the same change, for behavior that can be judged in Chromium: focus, keyboard, clipboard, history, and layout that can be measured (overlaps, overflow).
3. `visual`: an agent looks at screenshots, for appearance.
4. `provider` / `script`: a script, for real providers (`provider`) and for real data or real sites (`script`).
5. `chrome`: an agent operates a real Chrome, for multiple tabs and the browser's own features.
6. `human`: only Safari, iOS and touch devices, signing in with the user's own account, and judgments of taste or usability. Add one line saying why it has to be a human.

Start each remaining check you report with the name of its means (`visual`, `provider`, `script`, `chrome` or `human`). Do not report checks that only ask whether something feels off or is bothersome; such things are fixed when someone notices them in use.

`pnpm format` applies Biome formatting. `pnpm exec biome check --write .` also applies safe lint fixes (e.g. import extensions and import sorting).

## TypeScript rules

The server runs with Node's built-in type stripping (`node src/main.ts`), not a transpiler. Therefore:

- Use erasable syntax only (`erasableSyntaxOnly` is on): no `enum`, `namespace` with runtime code, parameter properties, or `import x = require()`.
- Relative imports must use the explicit `.ts` / `.tsx` extension (`import { app } from "./app.ts"`). Biome's `useImportExtensions` enforces this.
- Do not use tsconfig `paths`; refer to other packages by their workspace package name.
- Use `import type` for type-only imports (`verbatimModuleSyntax` is on).

Do not use `node --watch` (or `pnpm dev`) for automated verification; prefer tests or a one-shot `node src/main.ts`.
