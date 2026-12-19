# A checklist on two simulators and a phone

These are Chromium captures from a temporary hub with a fake brain. Both simulators
paired independently. The phone opened the same list through a sent page.

| State                               | Simulator                                 | Phone                                      |
| ----------------------------------- | ----------------------------------------- | ------------------------------------------ |
| First item checked                  | [Rows 1–4](checklist-sim-first.png)       | [One done](checklist-phone.png)            |
| Flick up                            | [Rows 5–8](checklist-sim-second.png)      | Same list                                  |
| Two edits from one revision         | [Conflict](checklist-sim-stale.png)       | One write                                  |
| Connection lost before confirmation | [Last drawing](checklist-sim-unknown.png) | Read back on reconnect                     |
| After restart, with a countdown     | [Split](checklist-sim-split.png)          | [Same deadline](checklist-phone-split.png) |

Compare the [core renders and gestures](../README.md#focused-shared-checklist).

## Reproduce

From the repository root, keep all three directories private to the run.

```sh
root=$(mktemp -d)
export OPENSHRIMP_CONFIG_DIR="$root/config"
export OPENSHRIMP_DATA_DIR="$root/data"
export OPENSHRIMP_STATE_DIR="$root/state"
mkdir -m 700 "$root/config" "$root/data" "$root/state"
nix develop -c bun run lab:build
nix develop -c bun run app:build
nix develop -c bun test packages/lab/src/device/rows.test.ts packages/lab/src/render/checklist.test.ts
```

1. Use the `live_page` MCP setup in [talk.test.ts](../../../packages/hub/src/talk.test.ts)
   on a free loopback port. Run `serve` with built-ins enabled, `makeBrain: () => new FakeBrain([])`,
   the two built `dist` directories as `labDir` and `appDir`, and the temporary data directory.
   Use the temporary config directory for `DeviceStore`, `TokenStore` and `loadLinkKey`.
2. Open `/?bare` in two fresh Chromium contexts and run `pairCommand` once for each.
   Enrol a third context with `phoneCommand` and its one-time link. Use light mode,
   a 390 × 844 phone viewport and device scale factor 1. Capture only the enrolled views.
3. With `live_page`, create a list in this order — Potatoes, Olive oil, Whole wheat crackers,
   Lemons, Lemons, Oat milk, Fresh basil, Dark chocolate. Create one countdown with a
   deadline 610 seconds ahead. Send a version 1 page titled **Market run** with two Text
   parts headed `## Shopping list` and `## Leave in`. Bind the first to every row ID in
   order and the second to the countdown. Open `/app/#/sent/<id>` on the phone.
4. Show the list at its current revision. Wait for the focused range and at least 400 ms
   of rest. Tap Potatoes on a simulator. Wait for the phone check and capture both.
   Clip the simulator to the 480 × 480 bounds of `[data-layout]` at 1×. Flick up from
   the middle of the list and capture the second page. Tick the second Lemons there
   and verify only the fifth item changes. Return to the first page.
5. On the phone uncheck Potatoes and check Olive oil. For the conflict, temporarily
   buffer incoming WebSocket message callbacks in both simulator contexts. Tap Potatoes
   on both, then release the callbacks in order. Check that the revision rose once and
   capture the losing simulator during its three-second warning.
6. Buffer incoming callbacks again on one simulator. Untick Potatoes, verify the revision
   advanced via MCP, then close that socket before delivery. Capture the warning before
   reconnect. Let the next socket deliver normally. Check that only the handshake and
   hello went out and the revision held steady.
7. Tick Potatoes, restart the hub with the same temporary directories, verify the check
   and untick it. Show the existing countdown alongside the list. Tap the byline to
   leave focus if needed. Capture both views within the same second. The absolute time,
   date and remaining seconds depend on the run.

For compatibility, reload one simulator with `/?bare&protocol=2` and verify a row tap
leaves the revision unchanged. An unpaired guest on a temporary development hub sees
private placeholders. Retire the list and check that only the countdown remains on
the simulator and the phone reports the unavailable section.
