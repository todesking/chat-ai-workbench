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
