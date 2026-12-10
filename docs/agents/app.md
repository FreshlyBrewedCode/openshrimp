# The phone app

`packages/app`: the phone app's shell, a PWA in design round 6's language (A · Ember refined;
[design README, "Phone"](../design/README.md#phone)), built with React and Vite like the lab, with
no UI framework. **It runs on a mock of the hub:** everything goes through one typed
`HubClient` (`src/hub/types.ts`) and today a `MockHubClient` (`src/hub/mock.ts`) holds the
fixtures behind it. The real link to the hub (ADR 0014, proposed) is the next task and plugs in
behind the same interface.

## Run it

```sh
nix develop -c bun install       # first time
nix develop -c bun run app:dev   # Vite on http://127.0.0.1:7973/app/, on the mock
```

Use `localhost` or `127.0.0.1`: the camera (the QR scan) needs a secure context, and those count
as one; on a phone over the LAN it does not (the scan then says so and offers the typed code).

Served by a hub (after `bun run app:build`, or `bun run demo`, which builds the lab and the app):
`http://127.0.0.1:7970/app/`. The lab stays at `/`. Without a build `/app/` answers 404 with
`bun run app:build` in it; `OPENSHRIMP_APP_DIR` points the hub elsewhere.

### The mock, from the address

The query sets the mock up (`src/main.tsx`), for playtests and screenshots:

| Flag                   | What it does                                                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `fixture=`             | `one` (default), `two`, `ask`, `two-ask`, `busy` (two asks, a sign-in to redo), `first-run` (no shrimp: the app opens on the first run) |
| `latency=<ms>`         | every request waits this long (default 350); the link connects after it                                                                 |
| `arrive=<s>`           | an ask ("Send mail to Robin?") arrives after this long                                                                                  |
| `shrimp=<s>`           | the shrimp answers every open ask this long after it came (the race)                                                                    |
| `expire=<s>`           | Calendar's sign-in runs out: it needs signing in again                                                                                  |
| `theme=light\|dark`    | pins the theme (otherwise the phone's setting)                                                                                          |
| `inset=<top>,<bottom>` | the safe areas a phone would give (screenshots: `54,34`)                                                                                |
| `freeze`               | time values stand still                                                                                                                 |

The mock's shrimp shows **482 916** first; a wrong code makes it show **250 731**, then
**613 058**; the third wrong code pauses pairing (round 7: three tries). Any address of the
pairing format pairs by QR. In the console, `__mock` is the client: `__mock.arriveAsk("send")`,
`__mock.shrimpAnswers("ask-send", "no")`, `__mock.signOut("mail")`, `__mock.dropLink()`.

Example: `http://127.0.0.1:7973/app/?fixture=busy&shrimp=20#/`.

## How it is built

- **`src/hub/`:** `types.ts` is the interface (below), `mock.ts` the simulated hub,
  `fixtures.ts` the sample data (round 6's, invented: no real names or accounts), `react.tsx` the
  provider and hooks (`useLive` over `useSyncExternalStore`, `useNow`).
- **`src/nav/`:** hash routes (`routes.ts`, pure: `parse`, `format`, `parentOf`, `under`) and
  the router (`router.tsx`): every pushed screen or sheet is a history entry that knows its
  depth, so the browser's back and the strip's back are one; back on a place opened cold goes to
  its parent; `reset` leaves a finished flow.
- **`src/ui/`:** the language as components (`kit.tsx`: `Screen`, `Pane`, `Strip`, `Key`,
  `Seg`, `Chips`, `Sheet`), `icons.tsx` (the device's kind icons from `glyphs.json`, the phone's
  own beside them), `device.tsx` (the shrimp's screen drawn by the lab's `SceneView`, never a
  screenshot; the shrimp rising for the first run and the hand-over), `undo.tsx` (the line with
  the undo).
- **`src/screens/`:** one file per place. **`src/qr/`:** the pairing address (`address.ts`, the
  Rust `parse`'s rules), the decoder (`decode.ts`), the camera (`camera.ts`).
- **Colours** come from `packages/schema` (`phone.ts`: the phone's light, dark and orange
  surfaces as roles over `tokens.json`); `theme.ts` puts them on the page as CSS variables
  through the CSS object model, `styles.css` picks per surface. No colour lives only here.
- **Type** in rem (16 px is 1 rem), so the phone's larger-text setting grows it; boxes grow with
  it (`min-height`, never a fixed height).

### The `HubClient`

State is `Live<T>` (`get`, `subscribe`), fed by the hub's events; requests are async and answer
once; failures are `HubError`s whose `fix` is the sentence the screen shows.

- `hub` (name, version, the link's state), `shrimps`, `screen(id)` (a scene and its widgets),
  `forgetShrimp`, `pair()` (a pairing window: `submit({kind: "qr", address} | {kind: "code",
code})` → paired, wrong code with tries left, paused, no shrimp), `handOver(id)`.
- `apps`, `setAppOn`; `connections` (with their tools and approval modes), `signIn(id)` (the
  provider's address and a promise for the hub's word), `setApproval(connection, tool, mode)`
  (both directions apply at once; the undo is the same call back).
- `asks`, `answer(id, value)` (the first answer counts: `{counted: false, by}` when a shrimp's
  came first); `settings`, `setRole`; `on(listener)` for transient events (announced to screen
  readers).

## The service worker and the policy

`src/sw.ts` (built to `dist/sw.js`, so its scope is `/app/` and it can never take over the lab)
caches the shell only: the page, the hashed files, the manifest and the icons
(`sw-policy.ts`, tested). It never stores anything under the hub's API, the device link, MCP or
`/health`. Not registered in development. The hub serves `/app/` with a strict content security
policy (`packages/hub/src/static.ts`, `APP_CSP`): everything from its own origin, no inline
script or style, no frames, no `<base>`, no forms. The manifest and the SVG icon are made from
the tokens and the glyph at build (`src/pwa.ts`); the PNG icons with
`nix develop -c bun packages/app/scripts/icons.ts`.

## Tests

`bun test packages/app`: the routes, the mock (every fixture's screens validate as widgets and
scenes), the QR decoder against generated codes of the pairing address (the device's own
`qrModules`, scaled, turned, dimmed, noisy), the service worker's policy, and the screens in a
DOM (`app.test.tsx`, happy-dom, test-only: what they say, what their buttons do, where back
goes).

## Screenshots

With the app running (`bun run app:dev`, or a hub serving it):

```sh
nix develop -c bun run app:shots /tmp/app-shots          # every screen, 390 × 844, light and dark
APP_URL=http://127.0.0.1:7970/app/ nix develop -c bun run app:shots /tmp/app-shots check
nix develop -c bun packages/app/scripts/boards.ts /tmp/app-shots   # the overview boards
```

`scripts/shots.ts` drives nix Chromium over the DevTools protocol (no browser library), with
the phone's safe areas, and reports a page that scrolls sideways or logs an error (a refused
script or style under the policy, when a hub serves it). The `check-*` shots are the narrowest
phone (360) and larger text (20 px); `check-sw` (under a hub) reports the worker's scope and
what it cached. Look at every board next to `R6rLight`, `R6rDark`, `R6rHome` and
`R6rOnboarding` (branch `design/round-6-mobile`, PR #112).
