# The phone app

`packages/app`: the phone app, a PWA in design round 6's language (A · Ember refined;
[design README, "Phone"](../design/README.md#phone)), built with React and Vite like the lab, with
no UI framework. Everything goes through one typed `HubClient` (`src/hub/types.ts`). **Served by
a hub it is the real app** (`src/hub/real.ts`, the owner role over the encrypted link, ADR 0014):
it adds this phone to the hub, keeps its key, and shows the hub's live state. **With `?fixture=…`,
and always in development (Vite), it runs on the mock** (`src/hub/mock.ts`, fixtures).

## Run it

```sh
nix develop -c bun install       # first time
nix develop -c bun run app:dev   # Vite on http://127.0.0.1:7973/app/, on the mock
```

### Try it on a real hub

`scripts/try-hub.ts` starts a hub in its own process with a **simulator paired as the shrimp**, a
**scripted brain** (no model, no Claude Code turn), two connections (`mail` signs in at a fake
OAuth provider on this computer, `calendar` has four tools) and the app's build under `/app/`,
and opens the enrolment window with its QR code and the code to type:

```sh
export OPENSHRIMP_CONFIG_DIR=$(mktemp -d) OPENSHRIMP_DATA_DIR=$(mktemp -d) OPENSHRIMP_STATE_DIR=$(mktemp -d)
nix develop -c bun run app:build
nix develop -c bun packages/app/scripts/try-hub.ts --port 7976     # [--shrimp paired|waiting|none]
```

Open `http://127.0.0.1:7976/app/` in a browser on this computer (loopback is a secure context)
and add the phone with the printed code (`Type it`), or open the printed link. Then type commands
into the script: `ask` (the brain asks to run a tool: an orange ask on the phone and the shrimp),
`phone` (a new enrolment window), `pair` (a simulator that asks to pair: its QR code and six
digits; `--shrimp none` opens the app on its first run), `drop` (the phone's link drops and comes
back), `remove <name>` (as `openshrimp device remove`), `quit`. The dirs are the three
`OPENSHRIMP_*` variables when set (throwaway ones only), else temp folders removed at `quit`. The
script passes them to the hub itself, so it never reaches the real ones.

**On a phone, against a hub you run:** the app needs HTTPS away from the hub's computer. Serve
the hub through `tailscale serve` (HTTPS on the tailnet name to the hub's port), start it with
`--allow-host <name> --public-url https://<name>`, run `openshrimp device invite` on its computer and
scan the QR code. On an iPhone: open the address in Safari, Share › Add to Home Screen, open
OpenShrimp from the Home Screen and scan the code (or type it) **inside the app**: the installed
app has storage of its own.

Use `localhost` or `127.0.0.1`: the camera (the QR scan) needs a secure context, and those count
as one; on a phone over the LAN it does not (the scan then says so and offers the typed code).

Served by a hub (after `bun run app:build`, or `bun run demo`, which builds the lab and the app):
`http://127.0.0.1:7970/app/`. The lab stays at `/`. Without a build `/app/` answers 404 with
`bun run app:build` in it; `OPENSHRIMP_APP_DIR` points the hub elsewhere.

### The mock, from the address

The query sets the mock up (`src/main.tsx`), for playtests and screenshots:

| Flag                   | What it does                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fixture=`             | `one` (default), `two`, `ask`, `two-ask`, `busy` (two asks, a sign-in to redo), `sent` (three pages), `live` (swim plan), `networks` (Desk with Tailscale, Bedside with Wi-Fi only), `first-run` (no shrimp, onboarding) |
| `latency=<ms>`         | every request waits this long (default 350); the link connects after it                                                                                                                                                  |
| `arrive=<s>`           | an ask ("Send mail to Robin?") arrives after this long                                                                                                                                                                   |
| `shrimp=<s>`           | the shrimp answers every open ask this long after it came (the race)                                                                                                                                                     |
| `expire=<s>`           | Calendar's sign-in runs out: it needs signing in again                                                                                                                                                                   |
| `theme=light\|dark`    | pins the theme (otherwise the phone's setting)                                                                                                                                                                           |
| `inset=<top>,<bottom>` | the safe areas a phone would give (screenshots: `54,34`)                                                                                                                                                                 |
| `freeze`               | time values stand still                                                                                                                                                                                                  |
| `notify=`              | Notifications (#292), comma-separated: `on` (questions), `pages`, `preview`, `lapsed`, and what the phone allows: `install`, `blocked`, `unsupported`, `hub`                                                             |
| `updates=`             | an update moment (#270; adds Bedside, on a battery): `current`, `ask`, `later`, `hub`, `restarting`, `not-back`, `updating`, `done`, `waiting`, `went-back`, `off`                                                       |
| `playback=`            | spoken replies, comma-separated: `on`, `missing` (no voice installed), `none` (a hub without them)                                                                                                                       |
| `networks=`            | with `fixture=networks`: see [Networks](#networks-383)                                                                                                                                                                   |

The mock's shrimp shows **482 916** first; a wrong code makes it show **250 731**, then
**613 058**; the third wrong code pauses pairing (round 7: three tries). Any address of the
pairing format pairs by QR. In the console, `__mock` is the client: `__mock.arriveAsk("send")`,
`__mock.shrimpAnswers("ask-send", "no")`, `__mock.signOut("mail")`, `__mock.dropLink()`,
`__mock.moment("waiting")` (an update moment), `__mock.shrimpWentBack("Desk")`. Update, from the
question, runs the whole update in the mock: the hub, its restart (the link drops), each shrimp.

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

### On a wide window (a tablet, a desktop browser)

The same app, laid out by a few rules rather than per screen (`src/nav/layout.ts`, pure and
tested; `src/ui/columns.tsx`; the `@media (min-width: 800px)` block at the end of `styles.css`):

- **From 800 px wide, two places side by side: the place and the one back goes to**
  (`planOf(route)`: the left column is `parentOf(route)`). Connections beside Mail's approvals,
  Settings beside a role, the home stack beside an ask or Connections. Home itself is the list,
  with the right side waiting for a choice. A **flow** (`isFlow`: pairing, the first run, a
  missing place; adding this phone in `boot.tsx` through `Solo`) is one column on its own. A
  new screen fits by its `parentOf` alone; a new flow is added to `isFlow`.
- **The route is the only truth.** Resizing across 800 changes how many places are drawn, never
  the address or the history. Every entry keeps the address of the one under it
  (`history.state.below`, the router's `nav.below`). On a wide window a place **beside** the
  open one (same parent: another connection, another ask, Settings while Apps is open)
  **replaces** it (`openHow`) only when the entry below is that very list, so back always goes
  to the list the person saw; else it stacks. A sheet always stacks. Opening the open place
  again does nothing. Panes that open a place take `to` (not `onClick`), so the list marks the
  one open beside it (`aria-current`, a bar on its left edge; `marks` when the pane opens a
  sheet for that place, as a signed-out connection does).
- **Focus:** whenever the opened place changes (back included), its headline takes the focus
  (`Columns`); the list's screen never takes it. A sheet gives it back to what opened it. One
  `<main>` (the opened place's); the strips are named "List actions" and "Actions".
- **Columns have a measure:** the list 340 to 440 px, the opened place up to 720, a flow up to
  600, centred; each scrolls on its own and keeps its strip at its bottom (sticky). The list's
  strip has no back and no link pill: the opened place's back goes up one place.
- **A sheet** is a dialog in the middle of the window, over the columns of the place it was
  opened from (`below`; opened cold, over `under`), so nothing behind it moves and Escape or
  the scrim return exactly there. Its strip is solid: on a short window the sheet scrolls and
  the keys never sit on its text. **The undo line** sits over the opened place's strip.
- **Safe areas:** a desktop has none. A phone on its side (in a browser tab: the installed app
  stays portrait) can be 800 wide: the columns keep clear of its left and right insets.
- **A mouse:** under `(hover: hover)` panes, keys, chips and the two-way control show a hover
  tint (the ink at 8 %, from the tokens); focus is the 3 px ring as on the phone. Enter answers
  in the typed fields (the enrolment code, the pasted sign-in address).
- **Words:** a browser with a mouse and no touch calls itself a browser, not a phone
  (`thisDevice()`: "Add this browser", Settings › This browser, the notification texts).
  Enrolment is unchanged: the
  browser is added with today's `openshrimp device invite` link (opened in it) or its typed code.
- **Below 800 nothing changes:** every phone screenshot of `app:shots` (390 and 360 wide, larger
  text) compared pixel for pixel equal before and after this layout came in.

The manifest keeps `display: standalone` and `orientation: portrait`; desktop browsers ignore
the orientation, so an installed app opens as an ordinary resizable window.

### The `HubClient`

State is `Live<T>` (`get`, `subscribe`), fed by the hub's events; requests are async and answer
once; failures are `HubError`s whose `fix` is the sentence the screen shows.

- `hub` (name, version, the link's state), `shrimps`, `screen(id)` (a scene and its widgets),
  `forgetShrimp`, `pair()` (a pairing window: `submit({kind: "qr", address} | {kind: "code",
code})` → paired, wrong code with tries left, paused, no shrimp), `handOver(id)`.
- `networks(id)` (the board's last answer, null until asked), `changeNetworks(id, action)`: [Networks](#networks-383).
- `apps`, `setAppOn`; `connections` (with their tools and approval modes), `signIn(id)` (the
  provider's address and a promise for the hub's word), `setApproval(connection, tool, mode)`
  (both directions apply at once; the undo is the same call back).
- `asks`, `answer(id, value)` (the first answer counts: `{counted: false, by}` when a shrimp's
  came first); `settings`, `setRole`, `setHeadlines`, `setPlayback`; `on(listener)` for transient events (announced to screen
  readers).

## The real app (ADR 0014; #156 the hub's side, #162 the app's)

`main.tsx` picks the mock or the real app; the real one is `boot.tsx` (`PhoneApp`), which
decides which phone this is:

1. A tab a sign-in provider sent back to (`?state=…&code=…` on the app's own origin) hands the
   address to the app that started it (`BroadcastChannel`, `src/hub/sign-in.ts`) and stops.
2. A link the app was opened with (`#join=…&hub=…`) is read (`parseJoin`) and taken out of the
   address bar at once.
3. No key, or a link to use: the browser is checked (`phone/support.ts`: a secure context,
   IndexedDB, Ed25519 in WebCrypto; an old one hears "Safari 17 (iOS 17), Chrome 137 or Firefox
   130"), then **Add this phone** (`screens/enrol.tsx`).
4. A key: the client connects. A hub that says it doesn't know this phone (`not-paired`) leads
   back to "This phone was removed"; nothing is deleted then (adding it again replaces the key).

### Adding this phone (`screens/enrol.tsx`, `phone/`)

- **The first screen** says what to do in one line: run `openshrimp device invite` on the hub's computer,
  scan the code it shows. The app's own scanner (`ui/viewfinder.tsx`, shared with pairing a
  shrimp: explained before the browser asks, started at once when the camera is allowed, a denied
  or missing camera says so and "Type it" becomes the action) reads the link; **Type it** takes
  the typed code (`XXXX-XXXX-…`, Crockford base32: case, dashes and I/L/O forgiven) or a pasted
  link. Every way enrols against **the app's own origin**; the hub named in the link must be the
  one that answers.
- **A link in the address** is used at once, except in an **iPhone's Safari tab**
  (`isIos() && !isInstalled()`): the screen says the installed app is a phone of its own (Share ›
  Add to Home Screen, scan there), and adds the tab only on "Use this tab". Without a link, an
  iPhone's tab shows the same hint under the scanner. A tab is a valid phone (Android, desktop).
- **The key** (`phone/enrol.ts`): `newPhoneKey()` (WebCrypto Ed25519, not extractable),
  `enrol({url: enrolUrl(origin), …})`, then the key pair and the pinned hub go into IndexedDB
  (`phone/store.ts`: database `openshrimp-app`, store `phone`, key `this`). Next to it a marker
  in `localStorage` (the phone's and the hub's names, nothing secret): a key gone with the marker
  still there is an **evicted key**: "Add this phone again", naming `openshrimp device remove
<name>` for the stale entry (the only place the command is named). `navigator.storage.persist()`
  is asked after every enrolment and a refusal is not mentioned.
- **Failures** (`enrolWords`): `closed` (run out or used: run `openshrimp device invite` again),
  `wrong-secret`, `wrong-hub`, `unreachable`, `timeout`, each a sentence on the screen.
- **After enrolment** the app opens with "Added to <hub> as <name>." (hidden during the first
  run, where the shrimp's bubble is the only voice); a hub with no shrimp opens the first run,
  one with shrimps the home stack.
- **Settings › This phone:** its name; Forget (a sheet) deletes the key and the marker and goes
  back to "Add this phone", naming `openshrimp device remove <name>` for the hub's list.
  Settings › Phones, adding a connection and entering secrets stay at the hub's computer: the
  app shows the command there ("Something else", and a connection with `auth: "secret"`).

### The client (`src/hub/real.ts`)

`RealHubClient` over `@openshrimp/owner-client`'s `OwnerLink` (`clientFor(phone, deps)`):

- **Live values:** the topics `hub`, `shrimps`, `apps`, `connections`, `asks`, `settings`,
  subscribed for as long as the client runs, mapped to the interface's shapes (`toShrimp`,
  `toApp`, `toConnection` with `auth` and `problem`, `toAsk` keeping the first and the last
  option, `toSettings`). **`screen(id)`** subscribes `screen:<id>` only while something shows it
  **and the page is visible** (`visibilitychange`); today the hub has one scene for every shrimp.
- **Link states:** `connecting`; `connected` only once the hub welcomed the phone **and the
  shrimps arrived** (so the first run never opens on a list that isn't there yet); after the first
  connection every drop or retry is `lost` ("Reconnecting…"); `refused` with `reason`
  (`removed` for `not-paired`, `version` for a hub of another owner vocabulary, `other`) and its
  sentence. While not connected the strip shows a calm pill where the spacer was (`kit.tsx`
  `LinkState`), the last state stays readable, an ask's keys give way to a line saying it can't be
  answered here now, and **every request is refused here at once** (`HubError` `not-connected`:
  "Not connected to <hub>. This works again once the link is back.") rather than queued.
- **Requests:** one per method; `OwnerRequestError`s become `HubError`s with the hub's `fix`
  (`unavailable` → `unreachable`); a request the hub's `ops` lack is `unknown` ("update the
  hub"). `pair()` opens a window (`pair-open`), relays the scanned pairing address or the six
  digits (`pair-submit`), closes it when the pairing screens are left; a window the hub closed by
  itself (five minutes) says so and the next try opens a new one.
- **Events** (for the screen reader): an ask that arrived or settled, a connection that signed
  out (both from the topics' changes), a pairing window that closed (the hub's event).
- **Signing in** (`connections.tsx` `SignIn`): "Sign in" asks the hub (`sign-in-start`), then the
  strip's action is a real link to the provider (`Open <site>`: a page opened after an await
  would be blocked). The provider ends on the hub's loopback callback, which a phone can't load:
  the sheet says so in two lines and takes **"Paste the address from the browser"**, sent once
  with `sign-in-finish` and never kept. The hub's `sign-in` event ends it however it ended (also
  at the hub's computer); leaving the sheet early sends `sign-in-cancel`. A redirect to an
  address of the app's own (none today) is caught instead: the tab it lands in hands it over
  (`sign-in.ts`), behind the same seam. The mock finishes on a pasted
  `http://127.0.0.1:7970/oauth/callback?code=…` (or by itself with `signInMs`).
- **No secrets at rest** beyond the phone's own key; the service worker still caches the shell
  only (the link's WebAssembly is a hashed file of the shell, from the app's own origin).

## Sent to you (#335)

Open `/app/?fixture=sent#/` for Home or `/app/?fixture=sent#/sent` for the inbox. Open the first
report to see both figures. At 320 px with a 22 px root font, the five days switch to rows.
The second report has long labels, a zero, a missing count and a link with a port. The last
one is kept. Try `__mock.dropLink(5000)` while reading. Any absent ID under `#/sent/<id>`
shows the gone screen. The default `one` fixture has an empty inbox.

The real client subscribes to [summaries](../../packages/protocol/README.md#sent-pages).
Only the open route holds a body in memory. It waits for the current delivery ID, then calls
`openPage`. After a paint in a visible document, `readPage` starts the seven days. The hub
supplies the deadline and decides whether releasing Keep removes an expired or superseded
edition immediately. Switching back to seven days asks for confirmation first.
A replacement has a new ID. Keep the old view only while its own ID
remains in the inbox. An open letter stays readable through a disconnect and its controls
wait for a fresh list. A refusal clears the letter. Hubs without pages omit the Home row.

To exercise the real client, the inbox test in `src/hub/real.test.ts` delivers synthetic
editions with `PageInbox.deliver` on a temporary hub and checks the owner link through
replacement, reconnect, release and removal. The reader uses no other content endpoint.

### Live parts in the letter (#353)

Open `/app/?fixture=live#/sent` and choose **Friday’s swim**. Press Tab to reach a row and
Space to check or uncheck it. Try `__mock.dropLink(5000)` and watch the clock. The
[offline letter](../design/builds/pages-live-offline.png) keeps its last readings in memory
and disables the list. Leaving the letter releases its watch, including a late reply.
The mock simulates source changes through `__mock.setReadings(parts)`.

On a hub offering [live parts](../../packages/protocol/README.md#live-parts-on-one-open-page),
the reader watches the delivery after opening it. Each reading replaces one Text part.
Its first Markdown heading, if present at the start, labels the list or countdown. Otherwise
the reader supplies a label. Older hubs show the original description. A
[retired source](../design/builds/pages-live-removed.png) leaves the rest of the report
and Keep in place.

Only the hub’s next view changes the check marks. A conflicting press never repeats.
On reconnect the reader waits for the same delivery in the fresh inbox and requests a new
watch before enabling rows. The phone corrects its clock from the welcome and counts down
to zero locally. Completion and cancellation come from the hub.

For the browser check, use two Chromium profiles with a temporary hub, scripted brain and
fake push. Deliver the fixture’s body with `PageInbox.deliverBound`, offering three rows
of a four-row list and a countdown. Open one copy in a hidden tab and check that the week
starts only in front. Delay the updated view to race two presses, then disconnect one
reader, edit on the other and delay the returning reader’s watch. Check the last list
stays disabled. Keep a copy across replacement, let the other expire and remove a reader.
To exercise an older hub, omit a live operation from the welcome as in the owner tests.

## Networks (#383)

A shrimp's page › **Networks** (`screens/networks.tsx`, `#/shrimps/<id>/networks`;
[ADR 0019](../adr/0019-networks.md), the hub's side in
[hub.md](hub.md#a-shrimps-networks-networks)). The pane shows only while the shrimp's item says
`networks` and the hub knows the request.

- **Wi-Fi:** up to eight saved networks, the one it is on marked "Connected now". That one can't
  be changed or forgotten here (USB does). The others open a sheet: a new password, or Forget,
  which asks first. **Add** takes a name as typed, spaces included (one at either end is pointed
  out), and it need not be in reach. At eight Add waits, and nothing is dropped to make room.
- **Open is a choice** (Has one | Open), never what an empty password field means.
- **Remote access** (a board that can use Tailscale): On and Off each open a sheet that says what
  follows, above all that switching it off while the shrimp uses it takes it offline. Orange only
  while the shrimp shows its QR code; the app never gets the code or its link. **Remove its
  sign-in** is there when it is off too: `disable` keeps the key, and the state can't say whether
  there is one.
- **Asking the board** (`hub/networks.ts`, `NetworkBook`, shared by the real client and the mock):
  one request at a time per shrimp. The page asks when it opens, when it comes back to the front
  and every 3 s while signing in is under way; Refresh asks at any time. Under a sheet it rests. The
  last answer stays readable through a drop, without its actions.
- **A change is sent once.** One waiting behind a list when the link drops is refused, never kept
  for the next link. Without an answer the sheet says it may have been made.
- **Passwords** live in the open sheet and the one request; the app stores none. The field is a
  real password field (screen readers don't read it out, keyboards don't learn it) with
  `autocomplete="off"`, outside any form, and the marks some password managers take as "not
  yours". A browser or a password manager may still offer to keep what is typed, or to fill one
  in: that is the person's setting, and the app can't rule it out. **Show** makes it plain text
  until pressed again.
- **Names** stay out of the address and the history:
  a sheet's route has a word made up for this run (`pickOf`).

On the mock: `?fixture=networks&networks=<flags>#/shrimps/desk/networks`, comma-separated `one`,
`full`, `fail`, `offline`, `hub` (the hub isn't ready), `waiting`, `login`, `connecting`, `lan`,
`away`, `error`. Without a state flag, Turn on walks through the sign-in. The pictures:
`app:shots <dir> networks`.

## Headlines (#213)

Settings › Cheap model › **Headlines** (`screens/headlines.tsx`, `#/settings/cheap/headlines`;
on a wide window beside the cheap model's page): where an agent's headline is written from and
the owner's style, as `brain.json`'s `agentHeadlineSource` and `agentHeadlineStyle`. The pane
under the cheap model's models shows only when the hub sends `headlines` in the `settings` topic
(a hub before #213 does not).

- **The source:** three radio panes, **Off, First line, Whole prompt** (off first, as the app's
  switches), each with the hub's own words on what it sends and where (Claude Code on the hub's
  computer over its login, or the cheap model's API by its host), as
  [claude-code.md](claude-code.md#privacy-what-leaves-the-session) says. "· the default" marks
  the source when `brain.json` names none. A note says when no model writes headlines (no cheap
  model, or `agentHeadlines: false`).
- **The style:** one field (the typed code's look, in ordinary words), at most 300 characters
  (`HEADLINE_STYLE_MAX`, the protocol's, which the hub's `STYLE_MAX` is), with a count that says
  how many too many. Save in the strip, or Enter (a keyboard; a phone's Done key): the hub makes
  the style one line anyway. An empty style removes it.
- **The hub** (`owner/headlines.ts`, `set-headlines {source?, style?}`): under `brain.json`'s
  lock it reads the file as it is on disk (edited by hand, perhaps), changes those two fields
  only (every other field, unknown ones too, stays, in its order), checks it with the rules of
  the start and writes it atomically. A file that is not JSON, or that the hub would refuse at
  start, is refused ("Fix it there") and never replaced. The running hub takes the change at
  once: the headlines read it at each job and each `GET /api/agents`, so the hooks follow at the
  next prompt. A hub that started with a broken `brain.json` answers `applies: "restart"`, and
  the screen says it applies at the next start. The log says the source and the style's size,
  never its words. The style is kept cleaned as a report's text is (`cleanText`: no control,
  invisible or direction characters) and on one line. A symlinked `brain.json` stays a link: its
  target is written, atomically in its own folder, with its mode (0600 only for a new file;
  `brain/roles-file.ts`, which `set-role` uses too); a read-only target is refused with where it
  is. **Trust:** a phone set to `device trust <name> off` may send less of the prompt (whole
  prompt → first line → off), not more (`refused`, "it can send less of your prompt, not more");
  the style it may change either way. A hub that started with a broken file still lets the
  screen change things (it says so above the choices); they apply at its next start.

## Spoken replies (an experiment)

Settings › **Spoken replies** (`screens/playback.tsx`, `#/settings/spoken-replies`): the hub
reads its reply aloud when the request was spoken, with a local voice (no cloud speech service),
and only on a compatible ESP32-S3 shrimp. **Off by default** (German, Thorsten).

- **Three choices, each applied at once:** on or off; the language; one of its two voices
  (`PLAYBACK_VOICES`: German Thorsten and Kerstin, English LJ Speech and Norman). Another
  language starts with its first voice. While one saves, all three wait and its pane says
  "Saving…"; what shows is the hub's state, so a refused change leaves the old choice.
- **The hub:** `settings.playback` is `{enabled, language, voice, ready}`; `ready` says the
  selected voice is installed. `set-playback {enabled, language, voice}` always carries the whole
  choice (a voice of another language is `invalid`) and answers with the new state. The owner
  service only passes it on: `OwnerServiceOptions.playback` (`state()`, `set()`) keeps it. When
  `set` throws, the phone gets `unavailable` with the way out, the reason goes to the hub's log.
  **Trust:** a phone set to `device trust <name> off` may turn it off, not on (`refused`).
- **A voice that is missing:** the page shows `openshrimp voice playback-setup`, to run on the
  hub's computer.
- **An older hub** (or one without spoken replies) sends no `playback` and doesn't name
  `set-playback` in `ops`: Settings shows no row.

## Notifications (Web Push, #292)

[Settings › Notifications](../design/builds/pages-notify-settings.png) has two switches,
**Questions** and **Sent to you**. Each is off until turned on for this phone. Once either
is on, **Show the text** controls both previews (the asker and question headline, or the
page title alone). **Send a test** works with either. Switching off the last one removes
the subscription. A hub without `hub.push.pages` gets the original question controls and
requests. Without `push-subscribe` or the `push` state, Settings hides Notifications.

- **The browser's side** is `phone/push.ts` (`PushPort`): `support()` (`yes`, `install` for an
  iPhone's Safari tab, `unsupported`, `blocked`), `subscribe(key)` (asks the permission **first,
  inside the press**: iOS asks only then; then subscribes with the hub's VAPID key and
  `userVisibleOnly`; a subscription for another key is replaced), `renew(key)` (the same
  without a press, only when the permission is given; it throws where the browser wants a press),
  `current()` (the subscription and the key it was made with), `unsubscribe()`, `closeExcept(open)`. The client takes it as `RealOptions.push` (tests give a fake).
- **The client** (`real.ts`): `notifications` (`{can, on, pages?, preview, rev?}` from the `hub` topic's `push`
  and the browser), `setNotifications(on, preview, pages)` (checks the link before the permission is
  asked, then `push-subscribe` / `push-unsubscribe`). Where offered, `push-reduce` removes
  one channel or hides previews directly at the hub even with permission blocked. Turning
  off the last channel removes the browser subscription only after the hub confirms the
  save. Where Web Locks are available, a second tab waits for that cleanup before
  subscribing again. After a reduction the client checks for a rotated endpoint using
  the new revision, without requesting permission. The client echoes the original `hub.push.rev` on all changes, including renewal,
  so another tab's edits win over stale browser work. Older hubs lack this guard.
  `testNotification()` sends `push-test`. When the screen opens, `prepareNotifications()`
  fetches the hub's key so the press waits for less. Once per run, when the hub says this phone is on, it sends the browser's subscription
  again (a browser may rotate it), or `push-unsubscribe` when the browser lost it. A subscription
  made with another key than the hub's present one (`push-key`) is renewed; where that needs a
  press, the client sends `push-unsubscribe` and `notifications.lapsed` makes the screen say the
  hub has a new key and to turn them on again (`notify=lapsed` in the mock). Whenever the
  open asks change while connected, the notifications of questions no longer open are closed.
- **The service worker** shows one notification per push (`shownFor` and `showPush` in
  `sw-policy.ts`: text only, a plain one when the push can't be read, since iOS wants one for
  every push, and it shows even when the list of notifications can't be had), closes those of
  questions no longer open (`open` in a question push), and tags each page by delivery ID.
  A tap opens `#/asks/<id>` or `#/sent/<id>`. The worker posts the route to an open app
  (skipping fixture tabs and sign-in callbacks) or opens a new window there. For pages the
  app acknowledges the exact route over a message port. If no reply arrives within 500 ms
  (for example an older app), the worker opens the delivery URL in a new window.
  Only the ID goes in notification data.
  The reader checks the inbox for that exact delivery, never the latest edition.
  A question opened cold says "Opening the question…" until the asks
  have had a moment to arrive (`ASKS_ARRIVE_MS`), then "Already answered" if it is gone.
- **Try it by hand:** `try-hub.ts` serves the app; on this computer (loopback is a secure context)
  Chrome can subscribe, and the hub then really sends to Google's push service. Tests and
  screenshots never do: `startKit({push: {fetch}})` takes the hub's fake push service
  (`packages/hub/src/push/fake-push.ts`).

### Installed browser check (#337)

The isolated run used Chromium with a fresh profile, the built PWA installed and launched
in standalone mode, phone dimensions and an emulated iPhone user agent. The hub kit ran
with a scripted brain and `FakePushService.fetch`. The browser's PushManager used the fake
subscription. The fake service verified VAPID and decrypted the actual POST in memory.

1. Enrol, enable both switches and leave previews off. Deliver the synthetic swim report
   and repeat the request. Dispatch the single decrypted payload as a push in the installed
   worker and check the notification text and tag with `getNotifications`.
2. Dispatch its notification click with the app open. Check the [report](../design/builds/pages-notify-open.png),
   the read acknowledgement and **Keep**. Enable previews and switch off Questions.
3. Replace an unkept edition. Check the title-only preview and that the older notification
   opens the [gone explanation](../design/builds/pages-notify-gone.png). Close the app and
   tap the latest one. Check its exact URL, reader title and read acknowledgement.

Chromium denies focus and window creation to synthetic clicks. The warm check used the worker's
actual message. The cold check launched the installed app with the URL passed to `openWindow`.
Real tap activation, background delivery and iPhone behaviour still need a physical playtest.
No push provider or personal account was used.

## Updates (#270)

`screens/updates.tsx`, round 10's board (moment 8), on the `updates` topic (ADR 0015; the hub's
side in [hub.md](hub.md#updates-openshrimp-update)):

- **The question on Home** (`UpdateHome`), like any ask: "Update to 0.3.0?"; opened
  (`#/update`), every device's two versions ("0.2.0 → 0.3.0"; the hub "goes first", a shrimp on a
  battery waits for the cable), the release notes (the GitHub tag) and **Later** / **Update**.
  The hub takes a Yes for the version it asks about, or for the one put off with Later; a Yes
  for any other (an older page, a question replaced since) is a conflict and says so. The corner
  says "again" only when this very version was put off before. **After Later** (on this phone
  or another) the question leaves Home; the update, opened, stays on offer: "Update to 0.3.0",
  "Asked again tomorrow 03:00", with Update in the strip (and Settings › Updates says the same).
- **Updating:** one pane per device (the hub's step, then each shrimp with its percent from the
  hub, `percent` in the run). **The hub restarts mid-update:** while the run is in its hub or
  restarting phase the dropped link reads "Restarting…" and "Hub restarting…" (`kit.tsx`
  `LinkState`), never "Reconnecting…", for at most six minutes since the link dropped (the
  launcher's five-minute trial and a minute; `hub/restart.ts`, `since` in the `lost` link state).
  Then the ordinary words come back ("Reconnecting…") with one line: "<hub> has not come back
  from its update." Once the hub's version changed the page reloads by itself on a calm screen
  (Home, the update, Settings; `NewAppReload`), since the open page is the older app; on a form
  it waits. A hub that refuses the page as of another vocabulary (`refused`, `version`) gets one
  reload too, never a second before a link was up again (a flag in session storage; no session
  storage: no reload), so it can never loop.
- **Done** is one calm line on Home ("Updated to 0.3.0", "1 waits" for a shrimp on a battery);
  it leaves once seen on Home and left (`openshrimp-updates-seen` in local storage). **A shrimp
  that went back** or declined says so in plain words (Desk: "Went back to 0.2.0", "0.3.0 did not
  start. Bedside was not started."), with Try again for the devices that did not update; it leaves once opened or
  after a day. A shrimp whose firmware did not change is "already current" and is not flashed.
- **Settings › Updates** (`#/settings/updates`): the version and the last check ("Check now"),
  the daily check and its time (in the hub's time zone, `zone`), automatic updates (off by
  default: hub first, then the shrimps), the pre-release channel, each shrimp with its version
  and hash (`firmware` in the `shrimps` topic: what the shrimp said when it connected this run,
  kept while it is offline; the hash is the git commit the firmware was built from).
  **The Yes for a hub's firmware key is never given on the phone**
  (the page says so): it stays on the shrimp.
- A hub that cannot update itself (a git checkout, a Nix build) says how to update it; Update is
  not offered there. Before the `updates` topic arrived (right after a reload) the screens say
  nothing about updates; only a hub whose `ops` lack them (from before updates) is said to say
  nothing about them.
- Every switch in the app reads **On | Off** (the kit's order since round 6).

## The service worker and the policy

`src/sw.ts` (built to `dist/sw.js`, so its scope is `/app/` and it can never take over the lab)
shows the notifications of Web Push (above) and caches the shell only: the page, the hashed files, the manifest and the icons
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
goes; adding this phone, an evicted key, a removed phone, the link's states, the paste sign-in).
**`src/hub/real.test.ts` runs the real client against a real hub** (`scripts/hub-kit.ts`: `serve`
in the test's process, temp dirs, port 0, a scripted brain, the simulator's own client as the
shrimp, `openshrimp device invite`'s own code): enrolment by link and by code, every topic, an ask
answered on the phone and one the shrimp answered first, apps, approvals, a role, pairing a
shrimp (a wrong code, then its QR code), signing in at the fake provider with the pasted
address, a request while the link is down, a removed phone, notifications on and off through the
hub's fake push service (a question pushed, its notification closed once answered, a test, the
reason when the browser can't), a press racing the renewal at start, the updates (#270: settings
kept, Check now against a fake GitHub, the question, Later, a stale Yes, the Yes leading to a
fake install and restart, Cancel refused); and without a hub, the screen's
subscription with the page hidden, the link's states, a hub of another vocabulary, the sign-in
capture.

## Screenshots

With the app running (`bun run app:dev`, or a hub serving it):

```sh
nix develop -c bun run app:shots /tmp/app-shots          # every screen, 390 × 844, light and dark
APP_URL=http://127.0.0.1:7970/app/ nix develop -c bun run app:shots /tmp/app-shots check
nix develop -c bun packages/app/scripts/boards.ts /tmp/app-shots   # the overview boards
```

**On a real hub, end to end** (`scripts/real-shots.ts`, the same kit; Chromium's fake camera
films the enrolment QR code, so the scan really adds the phone): add this phone (the screen, the
typed code, the scan), the first run, pairing the simulator by its digits, home on real data, the
reconnecting strip, an ask from the brain answered on the phone, the sign-in sheet with the
pasted address, a removed phone; light and dark; it fails on any console error (the hub's real
policy):

```sh
nix develop -c bun run app:build
nix develop -c bun packages/app/scripts/real-shots.ts /tmp/real-shots 7977   # CDP on 7978
```

**At other window sizes** (`SIZES`, each shot at each size, named `<name>-<w>x<h>-<theme>`; a
run of only desktop sizes gives the headless browser a mouse, so hover and the desktop words
show):

```sh
SIZES=820x1180,1280x720,1920x1080 nix develop -c bun run app:shots /tmp/app-wide
```

`scripts/shots.ts` drives nix Chromium over the DevTools protocol (`scripts/cdp.ts`, no browser library), with
the phone's safe areas, and reports a page that scrolls sideways or logs an error (a refused
script or style under the policy, when a hub serves it). The `check-*` shots are the narrowest
phone (360) and larger text (20 px); `check-sw` (under a hub) reports the worker's scope and
what it cached. Look at every board next to `R6rLight`, `R6rDark`, `R6rHome` and
`R6rOnboarding` (branch `design/round-6-mobile`, PR #112).
