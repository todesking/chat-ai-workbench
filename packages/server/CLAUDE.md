# @caw/server

- The request and response schemas are those of `@caw/shared`. Only path parameters (`src/params.ts`) and the queries and headers of single routes are defined here.
- Schemas imported from `@caw/shared` lack `.openapi()` at runtime (zod copies its methods when a schema is created): name them with `.meta({ id })` there.
- Fail with an `ApiError` (`src/errors.ts`; `toApiError` maps the domain errors of core). Declare in each route, with `errorResponses(...)` (`src/router.ts`), every error code it can return; the test helpers fail on undeclared ones.
- Routes change things through the operations of core, which publish the `AppEvent`; a route publishes none.
- Messages have no status of their own: `messageViews` (`src/views.ts`) attaches the generation writing them.

Route tests use `createTestContext()` (`src/test-helpers.ts`), `followEvents(t)` for `GET /api/events`, and `expectJson` to read responses, which fails on fields missing from the response schema. Two servers cannot run on one data directory, in tests either.
