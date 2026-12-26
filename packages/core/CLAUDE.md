# @caw/core

`src/index.ts` lists only the names the server uses; put what only the server's tests and the E2E tests use in `src/testing.ts` (`@caw/core/testing`).

`pnpm lint` checks which directory of `src` may import which, against the table in `scripts/check-imports.ts`.

Keep slow imports (jsdom, unpdf, gpt-tokenizer) out of the static import graph, so that the server starts fast: import them on first use.

## Database (`src/db`)

- A reply's state is stored only in `generations.status`; do not add a status to `messages`. Write a reply's content before finishing its generation, as the message is immutable from then on.
- When a paged list gets a new filter, add it to the list's `CursorConditions`.
- `search_documents`, `search_fts` and `project_document_fts` are kept in step by SQL triggers, not by application code.
- Tests use `openMemoryDatabase()` or a temporary `dataDir`.

### Migrations

After editing `schema.ts`, run `pnpm --filter @caw/core db:generate --name <change>` and commit the generated files in `migrations`. Never edit them by hand, except the SQL file of a custom migration (`pnpm --filter @caw/core exec drizzle-kit generate --custom --name <change>`), which is for what Drizzle cannot express, such as virtual tables and triggers, and for moving data. Separate its statements with `--> statement-breakpoint`.

- Add the new columns or tables, move the data and drop the old columns in separate migrations.
- Migrations run with foreign keys off, so a `DELETE` does not cascade: delete the children too.
- Rebuilding a table drops its triggers. Create them again in a custom migration right after it.
- Drizzle-kit drops the `ON DELETE` action of a referencing column added with `ALTER TABLE`: add the column without the key in one migration and the key in the next.
- Test a migration that moves data on a database in the older schema (`migrationsBefore` in `src/db/test-helpers.ts`).

## LLM calls (`src/llm`)

- What differs between provider types belongs in the type's `ProviderDriver` (`src/llm/drivers`). To add a type, add it to `ProviderTypeSchema` and write a driver.
- AI SDK types stay inside this directory; its public API uses the package's own types.

## Config and events

- Change providers through `Providers`, not `ConfigStore`, which does not clean up their credentials. A provider's ID (its key in `config.json`) never changes; show it to the user with `providerLabel`.
- `AppEventBus` tells what changed, never the new values. `GenerationEventHub` is unrelated: it carries the progress of single generations.
- Change conversations and projects through `src/operations` (posting messages and purging: `GenerationRunner`), not the functions of `src/db` and `src/projects`, which publish nothing.

## Generations and tools

- What the model is given goes through the `ModelContext` recorded for the LLM call (`src/context`): do not add to a request what the record does not show.
- Tools fetch only through `ToolContext.fetch`, which refuses private and local destinations in production (`defaultToolFetch`).

## Test helpers

`mockLlm` (`src/generation/test-helpers.ts`: an LLM adapter driven by hand), `testToolContext` (`src/tools/test-helpers.ts`), the SSE fixtures of `src/llm` (`openai-fixtures.ts`, `anthropic-fixtures.ts`), and `pdfBytes` (`src/tools/web-fetch/fixtures.ts`), which builds PDFs from code.
