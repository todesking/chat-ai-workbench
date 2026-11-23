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
  db.sqlite           conversations and generations (SQLite, WAL mode; plus -wal/-shm)
  backups/            database backups made with VACUUM INTO
```

Do not keep the data directory in a sync folder (Dropbox etc.) while the server is running: syncing a WAL-mode database can corrupt it. Sync the files in `backups/` instead.

`config.json` and `secrets.json` can be placed elsewhere with `CAW_CONFIG` and `CAW_SECRETS`. `config.json` may be edited by hand; changes are picked up automatically, and if the file becomes invalid the last valid configuration stays in effect. A provider's `apiKey` is one of `{ "secret": "<name in secrets.json>" }`, `{ "env": "<VAR>" }` or `{ "command": ["argv", "..."] }` (run without a shell; the trimmed stdout is cached in memory).

## LLM providers

A provider's `type` is `anthropic`, `openai` (Responses API), `google` or `openai-compatible` (Chat Completions; `baseURL` is required, and `providerOptions` go under the `openaiCompatible` key). Generation settings map to the AI SDK as follows:

- `params` become the common call options and `providerOptions` are passed through as is.
- `extraBody` is applied to the JSON request body as a JSON Merge Patch (RFC 7386) right before it is sent, so it can add, override or (with `null`) remove any field.

Failures before the response starts (HTTP 408, 409, 429, 500, 502, 503, 504, 529 and network errors) are retried up to 3 times with exponential backoff (1s, 2s, 4s with jitter), honoring `retry-after-ms` / `retry-after`. A requested wait over 60 seconds, or a 429 caused by `insufficient_quota`, fails immediately. Errors after the response has started are not retried.

The adapter records the request body actually sent, the response body as received (timestamped chunks) and a log of attempts, and exposes them while the response is streaming.

## Generations

`GenerationRunner` (`packages/core/src/generation`) implements `POST /api/conversations/:id/messages`. A request has an optional `parentId` (defaults to the conversation's active leaf; `null` for a new root), an optional `message` to add and an optional `generate: { settings?: <JSON Merge Patch> }`. Generating requires the node right before the new reply (the added message, or else the parent) to be a user message. The message, the generation (with its resolved settings, provider snapshot and input path) and an empty `streaming` assistant message are created in one transaction, `active_leaf_id` moves to the newest node, and the reply then runs in the background, independent of the HTTP request.

- While streaming, the partial content and the raw response are written about once a second; on completion, error or abort the message status and the generation's usage, finish reason, error, attempts and finish time are recorded. `generations.error` holds a JSON object `{ code, message, status?, details? }`.
- Each generation has a buffer of numbered events (`started`, `part-start`, `delta`, `part-end`, `usage`, `retrying`, then one of `finished`, `error`, `aborted`; seq starts at 1). Subscribers can resume after a given seq. The buffer is kept for 60 seconds after the generation ends; after that, a subscriber receives a single event with seq 0 describing the stored final state.
- Generations can be aborted by ID and run in parallel.
- On startup, `recoverInterruptedGenerations` marks messages left `streaming` and generations left `running` as errors (code `interrupted`), keeping partial content.
- After the first successful reply in an untitled conversation, a `purpose: title` generation runs with the reply's provider, model and params, a fixed title instruction and a small `maxOutputTokens` (`providerOptions` and `extraBody` are dropped), or with the preset named by `titleGeneration.presetId`. Its input is the path up to the reply plus a short request for the title; the result is written to the conversation's title unless one was set meanwhile.

## Database

The schema is defined with Drizzle in `packages/core/src/db/schema.ts`, and the SQL migrations generated by drizzle-kit are committed under `packages/core/migrations`. After changing the schema, generate a new migration (do not edit existing ones):

```sh
pnpm --filter @caw/core db:generate --name <change>
```

Pending migrations are applied when the database is opened. If an existing database has pending migrations, it is first copied to `backups/<timestamp>-pre-migration.sqlite`.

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
