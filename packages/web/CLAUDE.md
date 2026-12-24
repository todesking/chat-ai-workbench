# @caw/web

- Call the API through `apiCall(client....)` (`src/lib/api.ts`), and compare error codes with `hasCode`. Query keys and options are in `src/lib/queries.ts`.
- Do not poll (only the details of a running generation do). When the app shows something new, add it to `changedQueries` (`src/lib/changed-queries.ts`), which tells what to fetch again after a change, whether an event or an operation of the page made it known.
- Write an operation that changes the server's data as options in `src/lib/mutations.ts`, whose `onSettled` passes the change to `invalidateChanged`, and add the page's reactions where it is used. What may hold an API key must not become a mutation, as its variables are cached.
- A failed refetch keeps a query's `data`. Show an error alone only while `data` is undefined; otherwise leave the content mounted, with `RefetchNotice` above pages with input and `LoadError` next to a list's items.
- Read a paged list with `usePagedQuery`, whose `loadMore` does not cancel a running refetch, unlike `fetchNextPage`.
- Read the URL search with `useSearch({ select: <validator> })`: without `select`, `useSearch()` keeps unvalidated keys and values next to the validated ones.
- Pages scroll in the layout's `main` (`MAIN_ID`), not in the window.
- Keep the entry chunk small: load pages and heavy parts (the Markdown renderer, dialogs) lazily, and import only light modules in what the router and the sidebar load.
- Keep logic that can be pure in `src/lib`, with unit tests.
- Never load an image a Markdown text refers to, as its URL could carry what the model has read to another site.

## Tests

jsdom with Testing Library. `src/test-utils.tsx` has `mockApi` (stubs `fetch` per route), `renderApp` (renders the router at a path), `appEvents` (sends the app events), `deferred` (holds a response) and `chooseModel`. jsdom has no `EventSource`: `src/test-setup.ts` mocks `app-event-stream.ts` for every test, and a test of a running generation mocks `src/lib/generation-stream.ts` with `vi.mock`. The mocked `matchMedia` gives the inline sidebar and the aside pane's sheet unless a test stubs it.

## Dev server

Set its address with `CAW_DEV_HOST` and further host names with `CAW_DEV_ALLOWED_HOSTS`: `pnpm dev` would pass `--host` to the API server too.

## Styling

Tailwind CSS v4. Design tokens (colors, radius, fonts, font sizes, spacing) are defined in `packages/web/src/index.css`; the default color palette is disabled.

- Use token values only (`bg-primary`, `text-muted-foreground`, `rounded-md`, `text-sm`). If a value is missing, add a token to `index.css` rather than hard-coding it. Dark mode swaps token values, so components should not need `dark:` variants.
- Build UI from the primitives in `src/components/ui/` (shadcn/ui, adapted to the tokens). Do not use raw `<button>`, `<input>`, `<textarea>` or `<select>` outside that directory.
- `DialogContent` and `SheetContent` are built on `ModalContent` (`modal-content.tsx`), which gives the focus back on closing to what had it before (from a menu's item, to the menu's button), as Radix does so only for its own trigger, which the app does not use. It leaves the focus alone when it has moved elsewhere meanwhile, when the opener is gone, and when `onCloseAutoFocus` calls `preventDefault()`, as the aside's sheet and a jump from the table of contents do.
- Add shadcn/ui components with `pnpm exec shadcn add <name>` in `packages/web`. The CLI is a dev dependency (its `shadcn/tailwind.css` provides the `data-open:`-style variants), and `components.json` resolves its `#/` aliases through the `imports` field of `package.json`. Then run `pnpm exec biome check --write --unsafe packages/web`, rewrite `#/components/ui/...` imports to relative paths, and replace values outside the tokens (e.g. `bg-black/10` became `bg-overlay`). Class merging uses the `cn` package (`import { cn } from "cn"`).
- Arbitrary values (`p-[13px]`, `[&_svg]:size-4`, `p-(--gap)`) are forbidden outside `src/components/ui/`.

`pnpm lint` runs `check:styles` (`packages/web/scripts/check-styles.ts`), which enforces the last two rules, and Biome sorts Tailwind classes (`useTailwindSortedClasses`; apply with `pnpm exec biome check --write --unsafe`).
