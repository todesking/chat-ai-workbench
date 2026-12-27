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

`pnpm dev` starts the API server (`http://localhost:8787`) and the Vite dev server in parallel. Open the URL printed by Vite (usually `http://localhost:5173`, or the next free port); requests to `/api` are proxied to the API server.

To run the built app from a single server:

```sh
pnpm --filter @caw/web build
pnpm start                      # http://127.0.0.1:8787
pnpm start --data-dir ./tmp-data --port 9000
```

`pnpm start` serves `packages/web/dist` (any path outside `/api` falls back to `index.html`) together with the API. Options: `--data-dir <dir>` and `--port <port>` (default: `server.port` in `config.json`, then 8787). On startup the server locks the data directory (it refuses to start when another server is using it, whatever the port), loads the configuration, applies database migrations and marks generations interrupted by a previous shutdown as errors. Stop it with Ctrl-C; running generations are aborted and saved.

Run a single package:

```sh
pnpm --filter @caw/server dev    # API server with node --watch
pnpm --filter @caw/server start  # API server without watch
pnpm --filter @caw/web dev       # web UI only
pnpm --filter @caw/web build     # production build into packages/web/dist
```

The web dev proxy expects the API server on port 8787. It forwards requests from pages served by the Vite dev server (same origin, on a local host, an IP address or a host in `CAW_DEV_ALLOWED_HOSTS`, whatever port Vite picked) with the API server's own `Origin`; requests from any other origin are forwarded unchanged and rejected by the API server (`packages/web/dev-proxy.ts`).

To open the dev server from another device (e.g. over Tailscale), set its address with `CAW_DEV_HOST` rather than `--host` (the root `pnpm dev` passes its arguments to the API server as well, which rejects them):

```sh
CAW_DEV_HOST="$(tailscale ip -4)" pnpm dev
```

Pages reached by an IP address work as is. To use a hostname (such as a MagicDNS name), list it in `CAW_DEV_ALLOWED_HOSTS` (comma-separated, in the syntax of Vite's `server.allowedHosts`, where `.example.com` also allows subdomains); it is passed to Vite's host check and to the proxy. Anyone who can reach the dev server can use the whole API, including the configured API keys, so bind it to an address only you can reach rather than `0.0.0.0`.

## Data directory

Data lives in a single directory, resolved in this order:

1. the server's `--data-dir` option
2. `CAW_DATA_DIR`
3. `$XDG_DATA_HOME/chat-ai-workbench`
4. `~/.local/share/chat-ai-workbench`

```
<data-dir>/
  config.json         providers, presets and app settings
  config.schema.json  JSON Schema for config.json (generated on startup)
  secrets.json        API keys entered directly (mode 600)
  db.sqlite           conversations and generations (SQLite, WAL mode; plus -wal/-shm)
  server.lock         locked by the running server (safe to leave; a crash leaves no stale lock)
  backups/            database backups made with VACUUM INTO
```

Do not keep the data directory in a sync folder (Dropbox etc.) while the server is running: syncing a WAL-mode database can corrupt it. Sync the files in `backups/` instead.

`config.json` and `secrets.json` can be placed elsewhere with `CAW_CONFIG` and `CAW_SECRETS`. `config.json` may be edited by hand; changes are picked up automatically, and if the file becomes invalid the last valid configuration stays in effect. The keys of `providers` are the providers' IDs, which presets and generations refer to, so they should not be changed; give a provider a display name with its optional `name`. A provider's `apiKey` is one of `{ "secret": "<name in secrets.json>" }`, `{ "env": "<VAR>" }` or `{ "command": ["argv", "..."] }` (run without a shell; the trimmed stdout is cached in memory). Tools that need an API key take it from the optional `tools` section, keyed by tool name, with the same key sources:

```json
{
	"tools": {
		"kagi_search": { "apiKey": { "env": "KAGI_API_KEY" } }
	}
}
```

The web UI edits the same settings: Providers (API keys entered there go to `secrets.json` and are never shown again), Presets (including the default and title generation presets), General (submit key, database backups) and Trash (restoring deleted conversations). While `config.json` is invalid, a banner at the top of the app shows the error.

## LLM providers

A provider's `type` is `anthropic`, `openai` (Responses API), `google` or `openai-compatible` (Chat Completions; `baseURL` is required, and `providerOptions` go under the `openaiCompatible` key). Generation settings map to the AI SDK as follows:

- `params` become the common call options and `providerOptions` are passed through as is.
- `extraBody` is applied to the JSON request body as a JSON Merge Patch (RFC 7386) right before it is sent, so it can add, override or (with `null`) remove any field.

Failures before the response starts (HTTP 408, 409, 429, 500, 502, 503, 504, 529 and network errors) are retried up to 3 times with exponential backoff (1s, 2s, 4s with jitter), honoring `retry-after-ms` / `retry-after`. A requested wait over 60 seconds, or a 429 caused by `insufficient_quota`, fails immediately. Errors after the response has started are not retried.

The adapter records the request body actually sent, the response body as received (timestamped chunks) and a log of attempts, and exposes them while the response is streaming.

## Generations

`Conversations` (`packages/core/src/operations`) takes `POST /api/conversations/:id/messages` requests, and `GenerationRunner` (`packages/core/src/generation`) runs the generation of the reply. A request has a `parentId` (the message to add under; `null` for a new root), an optional `message` to add and an optional `generate: { base?, patch? }`. The settings of the generation are `base` with `patch` (a JSON Merge Patch) applied: `{ "type": "position" }` (the default) starts from the effective settings at the position, `{ "type": "generation", "generationId" }` from the snapshot of a generation (of any conversation) and `{ "type": "preset", "presetId" }` from the current values of a preset; an unknown generation or preset is refused with `invalid_reference`. Generating requires the node right before the new reply (the added message, or else the parent) to be a user message. The message, the generation (with its resolved settings, provider snapshot and input path) and an empty assistant message are created in one transaction, `active_leaf_id` moves to the newest node, and the reply then runs in the background, independent of the HTTP request.

- While streaming, the partial content and the raw response are written about once a second; on completion, error or abort the final content and the generation's status, error, output, steps and finish time are recorded. `generations.error` holds a JSON object `{ code, message, status?, details? }`.
- Only generations have a stored status. In the API, the state of a message is the status of its `generation` (`running` while the reply is being generated); a message without one (`generation` is null) is always complete.
- Each generation has a buffer of numbered events (`started`, `step-start`, `part-start`, `delta`, `part-end`, `part`, `usage`, `retrying`, then one of `finished`, `error`, `aborted`; seq starts at 1). Part indices are positions in the reply across steps; tool calls and results arrive complete in `part` events, and `usage` is the total so far. Subscribers can resume after a given seq. The buffer is kept for 60 seconds after the generation ends; after that, a subscriber receives a single event with seq 0 describing the stored final state.
- With tools enabled (the `tools` setting, keyed by tool name), a generation runs in steps: each step is one LLM call, the calls it makes are run in parallel and their results are appended, then the next step starts. The last step (`maxSteps`, default 8) is sent with tool choice `none`. Tool failures become error results for the model; unknown tools or invalid options fail the generation with `invalid_settings` before any LLM call. Every part (text, reasoning, tool calls and results) goes into the one assistant message. `generation_steps` holds a row per step (times, finish reason, token counts), `generation_attempts` its HTTP requests, `generation_tool_runs` its tool runs, `generation_raw` its request body and `generation_raw_chunks` its response chunks (appended while streaming). A generation's usage is the sum over its steps and its finish reason the last step's; a generation that fails before the first LLM call has no steps.
- Generations can be aborted by ID (also while tools run) and run in parallel.
- On startup, `recoverInterruptedGenerations` marks generations left `running` as errors (code `interrupted`), keeping partial content.
- After the first successful reply in an untitled conversation, a `purpose: title` generation runs with the reply's provider, model and params, a fixed title instruction and a small `maxOutputTokens` (`providerOptions` and `extraBody` are dropped), or with the preset named by `titleGeneration.presetId`. Its input is the path up to the reply plus a short request for the title; the result is written to the conversation's title unless one was set meanwhile.

## HTTP API

The server (`packages/server`) exposes the API under `/api`; routes are defined with `@hono/zod-openapi` and the OpenAPI document is served at `GET /api/openapi.json`. The web app uses the same routes through the Hono RPC client (`AppType`).

Lists are paged with the `nextCursor` of the previous page, which is valid only with the same filters or search terms (otherwise 400 `invalid_cursor`); `limit` may change between pages.

| Method and path                                           | Purpose                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/conversations`                                  | List conversations by latest activity (`limit`, `cursor`; `state`: `active` (default), `deleted` (the trash, by deletion time) or `all`)                                                                                                                                                                                              |
| `POST /api/conversations`                                 | Create a conversation (`title`, `defaultSettings`)                                                                                                                                                                                                                                                                                    |
| `GET /api/conversations/:id`                              | Metadata and all messages as a flat list with `parentId`; assistant messages carry a `generation` summary (provider, model, status, usage, finish reason, error)                                                                                                                                                                      |
| `PATCH /api/conversations/:id`                            | Change `title`, `defaultSettings` or `activeLeafId` (must be a message of the conversation)                                                                                                                                                                                                                                           |
| `DELETE /api/conversations/:id`                           | Soft-delete                                                                                                                                                                                                                                                                                                                           |
| `POST /api/conversations/:id/restore`                     | Undo a soft delete                                                                                                                                                                                                                                                                                                                    |
| `POST /api/conversations/:id/messages`                    | Add a node and/or generate (see Generations); returns `messages` (the created ones) and `generation` (as `GET /api/generations/:id` returns it, with the reply's id in `messageId`; null when none was started)                                                                                                                       |
| `GET /api/conversations/:id/effective-settings?parentId=` | Settings the next generation at that position starts from (empty: root)                                                                                                                                                                                                                                                               |
| `GET /api/generations`                                    | Generations across conversations, newest first (`limit`, `cursor`; exact-match filters `conversationId`, `purpose`, `status`, `provider`, `model`). Conversations in the trash are left out unless `includeDeleted=true` or `conversationId` is given. Items carry the conversation title, `attemptCount` and the reply's `messageId` |
| `GET /api/generations/:id`                                | Generation snapshot: settings, provider snapshot, input message ids, usage, error, `steps` (per step: times, attempts, usage, finish reason, tool runs)                                                                                                                                                                               |
| `GET /api/generations/:id/calls/:call/context`            | What an LLM call (from 0) gave the model: system prompt sections, tools and messages, each part with its treatment and the part it resolves to (null when not found); 404 for a call that does not exist                                                                                                                              |
| `GET /api/generations/:id/calls/:call/raw`                | Request body and raw response chunks of an LLM call (from 0), per attempt; empty while not recorded yet, 404 for a call that does not exist                                                                                                                                                                                           |
| `GET /api/generations/:id/events`                         | Progress as Server-Sent Events                                                                                                                                                                                                                                                                                                        |
| `POST /api/generations/:id/abort`                         | Abort; returns the generation once the partial output is saved as `aborted`, or as it is when it has already ended                                                                                                                                                                                                                    |
| `GET /api/events`                                         | Changes of the whole application as Server-Sent Events                                                                                                                                                                                                                                                                                |
| `GET /api/blobs/:hash`                                    | A stored blob (attached file, tool result body or raw response) with the media type it was stored with; 400 for a malformed hash, 404 if missing                                                                                                                                                                                      |
| `GET /api/tools`                                          | Tools generations can enable through the `tools` setting (`name`, `description`)                                                                                                                                                                                                                                                      |
| `GET /api/config/status`                                  | Path of `config.json` and its load error (`kind`: `missing`, `read`, `parse` or `schema`; null when valid)                                                                                                                                                                                                                            |
| `GET /api/config/app`                                     | App settings: `defaultPresetId`, `titleGeneration`, `ui` (effective `submitKey`)                                                                                                                                                                                                                                                      |
| `PATCH /api/config/app`                                   | Change app settings; omitted fields stay, `null` removes a setting                                                                                                                                                                                                                                                                    |
| `GET /api/providers`                                      | Providers in config order, with `id` (the key in `config.json`) and `name` (the display name, or null); for `{ "secret": <name> }` keys only `hasSecret` is returned, never the value                                                                                                                                                 |
| `PUT /api/providers/:id`                                  | Create or replace a provider (same shape as in `config.json`)                                                                                                                                                                                                                                                                         |
| `DELETE /api/providers/:id`                               | Delete a provider (presets and conversations using it are kept)                                                                                                                                                                                                                                                                       |
| `GET /api/providers/:id/models`                           | Models from the provider's list API merged with its manual `models`; failures return the error envelope (502 with the provider's status and response)                                                                                                                                                                                 |
| `GET /api/providers/:id/chatgpt`                          | ChatGPT sign-in state of a `chatgpt` provider: `status` (`signed-out`, `signed-in` or `needs-sign-in`), `email` and the access token's `expiresAt` (null when unknown); token values are never returned                                                                                                                               |
| `POST /api/providers/:id/chatgpt/login`                   | Start signing in to ChatGPT; returns `authorizeUrl` to open in the browser (redirecting to `http://127.0.0.1:<port>/auth/callback`) and the request's `expiresAt`                                                                                                                                                                     |
| `POST /api/providers/:id/chatgpt/logout`                  | Revoke the refresh token, remove the tokens and return the new sign-in state                                                                                                                                                                                                                                                          |
| `PUT /api/secrets/:name`                                  | Store an API key in `secrets.json` (`{ "value": ... }`); no endpoint returns secret values                                                                                                                                                                                                                                            |
| `DELETE /api/secrets/:name`                               | Delete a stored API key                                                                                                                                                                                                                                                                                                               |
| `GET /api/presets`                                        | Presets in config order                                                                                                                                                                                                                                                                                                               |
| `POST /api/presets`                                       | Create a preset (`name`, `settings`)                                                                                                                                                                                                                                                                                                  |
| `PATCH /api/presets/:id`                                  | Rename a preset and/or replace its `settings`                                                                                                                                                                                                                                                                                         |
| `DELETE /api/presets/:id`                                 | Delete a preset (references to it are kept)                                                                                                                                                                                                                                                                                           |
| `POST /api/backup`                                        | Back up the database into `backups/` and return the file's path                                                                                                                                                                                                                                                                       |

Timestamps are Unix milliseconds. Every error response has the form `{ "error": { "code", "message", "details"? } }`: `validation_error` (400, with the Zod issues in `details`), `not_found` (404), `invalid_reference`, `invalid_generation_position`, `invalid_settings` (400), `settings_not_configured`, `provider_not_found`, `config_invalid` (409; `config.json` is invalid, so settings cannot be saved), `api_key_unavailable` (409), `invalid_provider_type` (400; a ChatGPT sign-in route was called for a provider of another type), `parent_streaming` (409; a message or generation was requested under a message that is still being generated), `shutting_down` (503; a generation was requested while the server is stopping) and so on. Provider failures happen inside the background generation; they are reported as the `error` event and in the generation's `error` field, in the same `{ code, message, status?, details? }` shape with the provider's error body in `details`.

The events of a generation carry `id: <seq>`, `event: <type>` and the event as JSON in `data`. Reconnecting with `Last-Event-ID` resends only later events. The stream ends after the terminal event (`finished`, `error` or `aborted`), so clients should close their `EventSource` then instead of letting it reconnect.

`GET /api/events` tells what changed, whichever client changed it, as `event: <type>` and the event as JSON in `data`: `conversation` (`id`, `detail`; `detail` is false when only what the list shows changed), `generation` (`id`, `conversationId`; started or ended), `config` (`config.json`, its load error or the secrets) and `chatgpt` (`provider`; its sign-in). The new values are not included. Events have no id and are not sent again, so fetch the data again each time the stream opens. It stays open until the client disconnects or the server stops.

`GET /auth/callback` (outside `/api`) is where ChatGPT redirects the browser after the user approves a sign-in. It checks the request's `state`, exchanges the code for tokens and answers with a short HTML page saying whether the sign-in succeeded (`Cache-Control: no-store`; the page never contains the code or tokens). Deleting a `chatgpt` provider, or changing its type, revokes and removes its sign-in; a failed revocation is logged and does not fail the change.

The server listens on `127.0.0.1` only. Requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` are rejected (DNS rebinding), and so are requests with an `Origin` other than the app's own (`http://127.0.0.1:<port>`, `http://localhost:<port>`). Requests without `Origin` (curl, scripts) are allowed.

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
| `pnpm start`     | Serve the built web app and API  |
| `pnpm lint`      | Lint and format check with Biome |
| `pnpm format`    | Format all files with Biome      |
| `pnpm typecheck` | Type-check every package         |
| `pnpm test`      | Run all tests with Vitest        |

## Packages

- `packages/core`: domain logic
- `packages/server`: HTTP API (Hono)
- `packages/web`: web UI (Vite + React)
