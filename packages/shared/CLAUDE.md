# @caw/shared

- One file per domain. The files must not import each other in a cycle: a schema constant would be read before its module has initialized it.
- Use plain `zod`; nothing from Node or other packages.
- Schemas of the API get their OpenAPI component names and descriptions from `.meta({ id, description })`:
  - Use a named schema that may be null as `orNull(schema)` (`src/schema-helpers.ts`), not `.nullable()`.
  - `.extend()` drops the `id`, so give the result its own.
  - Give no `id` to the schemas `ConfigSchema` uses, but to a copy for the API, as `PresetViewSchema` does.
- Every error code of the HTTP API is in `ApiErrorCodeSchema` (`src/api-errors.ts`).
