# One shopping list, one countdown

**#313 · Runnable spike, never merge.** Both worked over the existing encrypted links.
Share the state and a few typed parts. Compose a reading page and a glanceable widget
separately. The missing device primitive is a tap on a list row. It needs a negotiated
event and firmware work before it can ship. [Proposed ADR 0018](../../adr/0018-pages-and-widgets.md)
answers the six questions in [round 11](../rounds/round-11-phone.md).

[One list on both screens](shared.png) · [Dark and large type](reading.png) ·
[Disconnected, reconnected and gone](away.png)

## Run it

From the repository root with Nix, Chromium on PATH and an unused loopback port 7972.
The runner accepts an absolute path to the Playwright Core module. To install it outside
the checkout and keep the output in a temporary directory, run the following in Bash.

```sh
work=$(mktemp -d)
export OPENSHRIMP_CONFIG_DIR="$work/config"
export OPENSHRIMP_DATA_DIR="$work/data"
export OPENSHRIMP_STATE_DIR="$work/state"
mkdir -p "$OPENSHRIMP_CONFIG_DIR" "$OPENSHRIMP_DATA_DIR" "$OPENSHRIMP_STATE_DIR"
nix develop -c bun install --frozen-lockfile
nix develop -c bun run app:build
nix develop -c bun run lab:build
nix develop -c bun test packages/hub/src/live-page.test.ts

mkdir "$work/browser"
(cd "$work/browser" && nix shell nixpkgs#bun -c bun add playwright-core@1.66.0-alpha-2026-12-10)
export PLAYWRIGHT_MODULE="$work/browser/node_modules/playwright-core/index.mjs"
nix shell nixpkgs#chromium -c nix develop -c bun packages/app/scripts/live-page.mjs "$work/boards"
ls "$work/boards"
```

With Playwright Core already available, point `PLAYWRIGHT_MODULE` to its `index.mjs` instead.
The [runner](../../../packages/app/scripts/live-page.mjs) creates another fresh set of three
directories for the hub. It pairs the browser simulator by reading its digits, enrols a
separate browser context through a one-time link, opens Sent to you from Home and drives
the controls. It closes Chromium and the hub and removes the private hub directories on
exit. Keep or delete the output directory as desired. The times in the pictures vary.

## What ran

- A real Bun hub served the built lab and phone app. The lab used its device link and
  the PWA used its owner link. Both were paired. The data were synthetic, the brain
  was a fake and no model, external service, microphone or hardware was used.
- The [hub resource](../../../packages/hub/src/live-page.ts) holds three items and one
  absolute deadline. Both widget specs passed normal hub validation. The two rendered clocks
  read 1,192 seconds and then 1,190 seconds together on the recorded run. The browser test
  allows a one-second difference between samples. A unit test compares the exact deadline
  and checks that the evaluator stops at zero.
- Tapping Mozzarella on the phone advanced the split widget to Tomatoes. Two taps on the
  shopping pane opened it full screen. Tapping the drawn Tomatoes row checked the native
  phone checkbox. Both showed two of three done. The test also rejected stale edits from
  both paths and a nonexistent row at the resource boundary.
- The runner put only the phone context offline and closed its owner socket. The existing
  page showed the last list with disabled controls and the countdown continued. A tap
  on Basil in the simulator reached the phone after reconnection. Unticking it on the phone
  brought the widget back to two. Removing both sources on the hub removed the widgets,
  timer and checkboxes, leaving the Markdown and both charts on the phone.
- The boards combine actual Chromium captures at 390 × 844 CSS pixels and the simulator's
  panel. The large-text root is 22 px instead of 16. The runner also checked for horizontal
  overflow at 320 px with large text. The application uses its existing Screen, Strip,
  icons, type and theme roles. The chart colours follow the round 11 report.

## Where the proof ends

- One in-memory resource, one hard-coded Home entry and one resolved `page` topic.
  The owner service sends the whole bounded document again on change. Its command requires
  a signed-in subscriber and accepts only a row, desired boolean and current revision.
  The [schema](../../../packages/schema/src/page.ts) bounds the resolved document at
  12 KiB. The [reader](../../../packages/app/src/screens/page.tsx) supports plain lines,
  second-level headings, bullets and bold spans. Other Markdown stays text. No raw HTML,
  links, pictures or agent-supplied commands.
- The simulator recognises the experiment's full-size Shopping list by widget ID and
  rendered row keys. A fresh element key carries each revision, forcing a new define.
  The new `list-check` event names that key and the row index. The hub checks pairing,
  ownership, element, membership and revision before mapping to the same setter used by
  the phone. This deliberately spends a whole define per change. There is no capability
  negotiation, generated schema refresh or Rust implementation. Today's hardware cannot
  tick a List. Only the simulator was tested.
- No authoring tool, app exports, durable store, restart recovery, multiple lists, series,
  inbox, notifications, Keep or seven-day expiry. The test removes the sources directly.
  It does not expire the page or wait twenty minutes for a timer alert. No cold offline
  open, concurrent network race, device reconnection, real phone or firmware testing.
  The app's normal connection state can become ready just before the page resnapshot.
  A stale write then fails the revision check. Gate input on the fresh snapshot in production.
- Focused tests only. This branch changes protocol vocabulary without regenerating public
  artifacts. Follow-up work should start from main.
