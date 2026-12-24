# @caw/e2e

## E2E tests

`packages/e2e` (`@caw/e2e`) holds Playwright Test specs (`tests/*.spec.ts`, Chromium only). `pnpm e2e` runs them against the built web app, so run `pnpm --filter @caw/web build` first (the server fixture fails with that hint when `packages/web/dist` is missing); it runs 3 workers (`workers` in `playwright.config.ts`, fewer than the default so that it does not overload the machine beside the unit tests); extra arguments go to `playwright test` (`pnpm e2e tests/chat.spec.ts`, `--headed`, `--ui`). Install the browser once with `pnpm --filter @caw/e2e exec playwright install chromium`, outside the agent sandbox (it cannot write `~/Library/Caches/ms-playwright` or reach the download host). Inside the sandbox (`SANDBOX_RUNTIME=1`), `playwright.config.ts` launches Chromium with `--single-process`, as Seatbelt denies its Mach `bootstrap_check_in`, and `src/fixtures.ts` launches a browser per test, as that browser crashes when it needs a second renderer (so a test cannot open a second page either); elsewhere it runs multi-process. Use the default headless shell (the `chromium` channel does not start in the sandbox).

- Import `test` / `expect` from `src/fixtures.ts`. Each test gets `llm` (a `FakeLlm` from `src/fake-llm.ts`), `server` (`startTestServer` from `src/server.ts`: `startServer` in the test process on port 0 with a fresh temporary data directory and `packages/web/dist`; `url`, `dataDir`, `configPath`, `warnings`; `configJson(config)` gives a file's text), `api` (a Hono RPC client for the server) and a `baseURL` pointing at the server, so `page.goto("/")` opens the app. The server's `config.json` comes from the `serverConfig` option (default `e2eConfig`: an `openai-compatible` provider `fake` whose `baseURL` is the fake LLM, model `fake-model`, and a default preset using it); change it with `useServerConfig(build)` from `src/fixtures.ts` in a file or `describe` block (`test.use` would take the function for a fixture). Tests that stop the server use `restartTest` from `src/fixtures.ts` instead: its `childServer` (`ChildServer` from `src/child-server.ts`) runs the server in a child process through the E2E-only launcher `src/launch-server.ts`, and `stop("SIGKILL")` (a crash) or `stop("SIGTERM")` (a shutdown, as on Ctrl-C) and `start()` bring it back on the same port and data directory, so the open page reconnects; `api` and `baseURL` point at it.
- Tools fetch through `createSiteToolFetch` (`src/tool-fetch.ts`, given to both servers as `startServer`'s `runner.toolFetch`, which the CLI cannot set): only the host `SITE_HOST` resolves (to the loopback address of the `site` fixture, a `TestSite` from `src/test-site.ts`), so tools never reach the network. Register pages with `site.page(path, body, contentType)`, give tools `site.url(path)` and the browser `site.directUrl(path)` (tools refuse loopback IP literals in URLs), hold a path's responses with `site.hold(path)` (returns the release function) and count requests with `site.requestsTo(path)`. The services tools call by a fixed URL, such as Kagi, are answered with JSON by `server.toolAnswers.set(url, body)`.
- `FakeLlm` (`src/fake-llm.ts`) is an OpenAI-compatible HTTP server in the test process, so requests go through the real driver and raw data recording. Replies and title generations are answered from separate queues: `llm.reply(text)`, `llm.replyError(status, message)` (use 4xx for an immediate failure, as 429 and 5xx are retried with backoff), `llm.replyToolCalls(calls)` (one step; queue the next step's answer after it), `llm.replyStream()` to send the chunks by hand, and `llm.title...` likewise. Every request is kept in `llm.requests`.
- Seed data through the API with the helpers in `src/api.ts` (`createConversation`, `sendMessage`, `importConversation` for a whole tree of messages with any parts, `waitForConversation`, ...) or `api` directly. Look in `src/ui.ts` for a locator or an action before writing one. Wait for its `animationsFinished` before measuring or pointing at something that animates in, such as a sheet or a popover, and before clicking outside a menu just opened, which listens for outside clicks only some milliseconds after it appears. `src/selection.ts` selects text with real mouse input: Chromium does not extend a collapsed caret with Shift + arrows in text that is not editable (start from a double-clicked word), and pressing inside a selection drags it (`clearSelection` first).
- Playwright matches a file argument against the whole path, so `pnpm e2e projects` runs everything when the repository is under a directory of that name: write `tests/projects.spec`.
- To check that something does not flicker or jump, record it with `recordFrames(page, selector)` (`src/frames.ts`: the element's text, top, height and scroll position, and with the `count` option its number of descendants matching a selector, in every frame shown, until the returned function is called) rather than only its final state; a state that lasts less than a frame is not seen, so hold the responses (`page.route`) of a refetch that must not be waited for. `animationsFinished` never resolves while a spinner turns in the element, so do not wait for it on a thread with a running reply.
- A reply that the fake LLM finishes at once is often shown from the conversation's refetch, which drops the page's subscription before the stream's end arrives (the title still shows up, through the application's events); send a chunk and wait for it on the page before `finish()` when a test is about the page receiving the stream's end.
- Wait with locator assertions (auto-waiting) and `expect.poll`; never use fixed `page.waitForTimeout` sleeps.

## Visual review

`packages/e2e/visual/*.visual.ts` holds scenes: screens brought into a fixed state and photographed for an agent to look at. `pnpm visual` runs them against the built web app (`playwright.visual.config.ts`, launched like the E2E tests; `pnpm e2e` does not run them), and extra arguments go to `playwright test` (`pnpm visual markdown`, `pnpm visual -g "long-math"`; a file's name is matched against the whole path, so give `visual/projects` for a name that a directory above has too). The images are not compared with earlier ones. Each run empties `packages/e2e/visual-results/` (ignored by git) and writes the images and the scenes of that run there: `index.json` for agents (per scene its `checks`, its `images` with absolute paths, and the `failures` of the views that did not finish) and `index.html` for people.

After changing how the web app looks:

1. Add or update the scenes that show the change (`pnpm --filter @caw/web build` first) and run them with `pnpm visual <file>`.
2. Open every image listed in `index.json` and judge each of the scene's `checks` as pass, fail or cannot tell. A passing run only means that the images were taken.
3. Fix what fails, or report it as a defect. Leave only the checks you cannot tell (matters of taste, for example) to a person, with the paths of the images. The change is done once this is.

Writing a scene:

```ts
scene(
	"table",
	{ checks: ["The table's borders are visible.", "No cell is cut off."] },
	async (context) => {
		const { message } = await openReply(
			context,
			"| a | b |\n| --- | --- |\n| 1 | 2 |",
		);
		await context.shot("", { of: message });
	},
);
```

- `scene` (`src/scene.ts`) runs its function once per view with a fresh server and the fixtures of `src/fixtures.ts` (`page`, `api`, `llm`, `server`, `site`) in `context`. The views are `light-wide`, `dark-wide` (1280x900), `light-narrow` and `dark-narrow` (390x844); give `views` when fewer tell enough, and `config` for another `config.json`. `openReply` opens a conversation with a finished reply, after `prepare` has added to it. For a server that crashes, start a `ChildServer` in the scene and open the page at its `url` (`generations/interrupted`).
- Write `checks` as sentences that an image can show to be true or false. What can be measured (overflow, overlap, a position) belongs in an E2E test instead.
- `shot(name, options)` waits until the page has settled (requests but the event streams, fonts, highlighting, diagrams, scrolling and animations) and takes the current view, with menus and dialogs open and scrolled as it is. Before it, wait with a locator assertion for what an action opens, as settling does not tell that it has appeared.
- Selections are drawn in about the colors of Chrome on macOS (`SELECTION_STYLE`), as the headless browser's own hide dark text.
- Keep the images few and small: `of` shows one element whole (the view is made higher for it, which loses the scroll position), `around` crops the view as it is to some elements with a `margin`, and `zoom` doubles the resolution for thin lines and small text.
