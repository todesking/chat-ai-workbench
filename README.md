# chat-ai-workbench

A local chat workbench for LLMs.

## Requirements

- Node.js 24 (see `.node-version`)
- pnpm 12 (pinned via `packageManager` in `package.json`; `corepack enable` picks it up)

## Getting started

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts the API server (`http://localhost:8787`) and the Vite dev server in parallel. Open the URL printed by Vite (usually `http://localhost:5173`); requests to `/api` are proxied to the API server.

Run a single package:

```sh
pnpm --filter @caw/server dev    # API server with node --watch
pnpm --filter @caw/server start  # API server without watch
pnpm --filter @caw/web dev       # web UI only
pnpm --filter @caw/web build     # production build into packages/web/dist
```

The server port can be changed with the `PORT` environment variable (the web dev proxy expects 8787).

## Data directory

Data lives in a single directory, resolved in this order:

1. the `dataDir` option (e.g. a `--data-dir` flag)
2. `CAW_DATA_DIR`
3. `$XDG_DATA_HOME/chat-ai-workbench`
4. `~/.local/share/chat-ai-workbench`

```
<data-dir>/
  config.json         providers, presets and app settings
  config.schema.json  JSON Schema for config.json (generated on startup)
  secrets.json        API keys entered directly (mode 600)
```

`config.json` and `secrets.json` can be placed elsewhere with `CAW_CONFIG` and `CAW_SECRETS`. `config.json` may be edited by hand; changes are picked up automatically, and if the file becomes invalid the last valid configuration stays in effect. A provider's `apiKey` is one of `{ "secret": "<name in secrets.json>" }`, `{ "env": "<VAR>" }` or `{ "command": ["argv", "..."] }` (run without a shell; the trimmed stdout is cached in memory).

## Scripts

| Command          | Description                      |
| ---------------- | -------------------------------- |
| `pnpm dev`       | Start server and web in parallel |
| `pnpm lint`      | Lint and format check with Biome |
| `pnpm format`    | Format all files with Biome      |
| `pnpm typecheck` | Type-check every package         |
| `pnpm test`      | Run all tests with Vitest        |

## Packages

- `packages/core`: domain logic
- `packages/server`: HTTP API (Hono)
- `packages/web`: web UI (Vite + React)
