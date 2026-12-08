# Apps on the hub

An **app** is something the shrimp keeps doing without a model ([ADR 0007](../adr/0007-apps-on-the-hub.md)):
an assistant writes a manifest once, the hub validates and keeps it, and from then on the hub
runs its functions on a schedule, on device events and when an agent calls one of its actions.

- The format and the checks that need no sandbox: `packages/schema/src/app.ts`
  (`AppManifestSchema`, `checkManifest`, `checkParams`, `paramsJsonSchema`; Apache-2.0). JSON
  Schema: `packages/schema/generated/app.schema.json`.
- The runtime: `packages/hub/src/apps/` (`runtime.ts` the `AppRuntime`, `run.ts` one run and its
  tools, `validate.ts` validation and test runs, `sandbox.ts` + `quickjs.ts` the sandbox).
- The test apps (`packages/hub/src/apps/test-apps.ts`): a Reminders app close to the built-in one,
  and a small one with a toggle, a trigger and a load.

## A manifest

A complete small app: "remind me at 19:00", answered Later or Done on the device. (A test keeps
this example valid: `validate.test.ts`.)

```json
{
  "manifestVersion": 1,
  "id": "reminders",
  "title": "Reminders",
  "description": "Reminds you at a time you choose; answer Later or Done on the device.",
  "state": { "items": [], "next": 1 },
  "widgets": {
    "due": {
      "schemaVersion": 1,
      "root": "widget",
      "elements": {
        "widget": {
          "type": "Widget",
          "props": { "status": "needs-you" },
          "children": ["text", "choice", "label"]
        },
        "text": { "type": "Value", "props": { "text": { "$state": "/text" }, "short": "due" } },
        "choice": {
          "type": "Choice",
          "props": {
            "options": [
              { "label": "Later", "value": "later" },
              { "label": "Done", "value": "done" }
            ]
          }
        },
        "label": { "type": "Label", "props": { "text": "Reminder" } }
      }
    }
  },
  "actions": {
    "add": {
      "description": "Add a reminder: what, and when (\"19:00\", \"+30m\" or ISO 8601).",
      "params": {
        "text": { "type": "string", "maxLength": 40 },
        "at": { "type": "string", "description": "\"19:00\", \"+30m\" or ISO 8601" },
        "repeat": { "type": "string", "enum": ["daily", "weekdays"], "optional": true }
      },
      "sample": { "text": "Take out the trash", "at": "19:00" },
      "code": "const n = await tools.store.get(\"/next\");\nconst id = \"r\" + n;\nawait tools.store.set(\"/next\", n + 1);\nawait tools.store.set(\"/items/-\", { id, text: params.text });\nawait tools.schedule.at(params.at, \"fire\", { id }, { id, repeat: params.repeat });\nreturn { id };"
    }
  },
  "functions": {
    "fire": {
      "code": "const item = (await tools.store.get(\"/items\")).find((i) => i.id === params.id);\nif (!item) return;\nawait tools.screen.show(\"due\", { key: item.id, state: { text: item.text } });"
    },
    "answer": {
      "code": "await tools.screen.dismiss(params.key);\nif (params.answer === \"later\") await tools.schedule.once(\"+30m\", \"fire\", { id: params.key }, { id: params.key + \".later\" });"
    }
  },
  "on": { "due.choose": "answer" }
}
```

"Remind me at 7 to take out the trash" is then one call: `add({ text: "Take out the trash", at: "19:00" })`.

| Field                  | What                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifestVersion`      | `1`                                                                                                                                               |
| `id`                   | lower case, digits, dashes; ≤ 32. Stays the same across versions                                                                                  |
| `title`, `description` | ≤ 40 and ≤ 200 characters; shown in the apps list                                                                                                 |
| `state`                | the store's initial document: one JSON object, ≤ 64 KiB                                                                                           |
| `widgets`              | **templates**: widget specs ([design README](../design/README.md), the `show` tool's rules) whose `$state` reads the state each show passes. ≤ 12 |
| `functions`            | `{ code, description?, sample? }`: `code` is a function body (below); `sample` is the params for its test run at save                             |
| `actions`              | functions agents call as tools: `{ description, params, code, sample }`. `sample` is required when there are required params                      |
| `triggers`             | `[{ run, at \| every, repeat?, params? }]`: declarative schedules, same forms as below                                                            |
| `loads`                | `[{ run, every, into? }]`: runs when the app starts and every N; the result goes into the store at `into`                                         |
| `on`                   | `{ "<template>.<choose\|toggle\|dismiss>": "<function>" }`: device events on the app's widgets                                                    |
| `arrangement`          | kept, not applied yet (a warning says so)                                                                                                         |
| `grants`               | **derived** from the code when it is saved (`screen`, `store`, `schedule`); written by hand it is replaced, with a warning                        |

Functions and actions share one set of names. **Action params** are a small subset of JSON
Schema per param: `type` (`string`, `number`, `integer`, `boolean`, `array`, `object`),
`description`, `optional: true`, `enum`, `maxLength` (strings; arrays: items), `min` / `max`
(numbers), `items` (arrays: `{ type }`). Unknown params are refused. `paramsJsonSchema()` turns
them into an MCP tool's `inputSchema`.

## Functions

`code` is the body of `async function (params, ctx, tools) { … }`: plain modern JavaScript
(QuickJS-NG), strict mode, `await` the tools. The first line of `code` is line 1 in errors.

- `params`: what the caller passed (JSON). An action's params are checked against its types
  before it runs. A device event passes `{ key, template, answer }` (`choose`: the option's
  `value`), `{ key, template, value }` (`toggle`: the new state) or `{ key, template }` (`dismiss`).
- `ctx`: `{ now, timeZone, app, via, schedule? }`. `now` is the hub's clock in epoch ms when the
  run starts (for a firing: the time it actually fires); `Date.now()` and `new Date()` return it
  and do not move. `Date`'s local-time methods (`getHours()`, …) use the hub's zone (`timeZone`,
  with DST); `toISOString()` is UTC. `via` is `action`, `schedule`, `event`, `load`, `call` or
  `test`. A run from a schedule has `schedule: { id, due, late }` (`late`: a minute or more after
  `due`, e.g. after a restart).
- `console.log` (and `info`, `warn`, `error`) is collected, 50 lines per run: in a test run's
  result and in `runs(id)`. Nothing is printed.
- No network, file system, timers, `fetch`, `process` or host globals. Return JSON (or nothing).

**A run is all or nothing.** The function works on a copy of the store; `screen` and `schedule`
calls are checked when made (an error points at that line) but only recorded. When it returns,
the store is written once and the recorded calls are applied in order. When it throws (or a limit
hits), nothing happened. Runs of one app take turns, so each sees the store as the last one left
it.

### Tools

| Tool                                                     | Does                                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `tools.store.get(path?)`                                 | the value at a JSON Pointer (`"/items/0/text"`; `""` or none: the whole store), or `undefined`                                         |
| `tools.store.set(path, value)`                           | set it; objects on the way are created; `"/items/-"` appends to an array. Over 64 KiB is refused                                       |
| `tools.store.patch(path, value)`                         | JSON merge patch at the path: objects merge, `null` deletes a key                                                                      |
| `tools.screen.show(template, { key?, state? })`          | create or replace the widget for this template and key (default key `"main"`); returns `{ id }`                                        |
| `tools.screen.dismiss(key, template?)`                   | take the app's widgets with this key (of one template, or all) off the screen                                                          |
| `tools.schedule.at(when, fn, params?, { id?, repeat? })` | run `fn` at `when`: epoch ms, ISO 8601, `"+30m"`, `"19:00"`; with `repeat: "daily" \| "weekdays"` every day. Returns the id            |
| `tools.schedule.once(when, fn, params?, { id? })`        | the same, never repeating (reads well for a snooze)                                                                                    |
| `tools.schedule.every(interval, fn, params?, { id? })`   | every `"5m"`, `"2h"` or N seconds (at least 10 s)                                                                                      |
| `tools.schedule.cancel(id)`                              | remove one; true when it existed                                                                                                       |
| `tools.call(fn, params?)`                                | run another function of the app in the same run (same store copy, same all-or-nothing); returns its result. At most 3 deep, 20 per run |

The schedule forms and rules (time zone, DST, firing after a restart) are the hub's scheduler's:
[hub.md, Schedules](hub.md#schedules). Give a schedule an `id` (an item's id) to cancel or
replace it without storing anything; ids starting with `trigger.` or `load.` belong to the
manifest's own triggers and loads. A function has only the tool namespaces the app was granted;
`tools.call` needs no grant.

### Widgets from templates

- The widget id is `<app>.<template>.<key>` (`reminders.due.r1`; hashed when longer than 64), so
  two reminders due at once are two cards, and a show of the same template and key replaces the
  widget in place (a value change goes out as a patch).
- The widget's state is the template's own `state` with the show's `state` over it (top-level
  keys). It must hold every `$state` path the template binds.
- The widgets belong to `app:<id>`. The assistant (compose grant) can still `update` and
  `dismiss` them and sees them in `list`; a widget dismissed by anyone is forgotten by the app.
- An app shows at most **8** widgets at once.
- **After a hub restart** the runtime puts back the widgets the app was showing, with the state
  it last gave them (a toggle's new state included). No code runs for that: the screen comes back
  as it was. A widget whose template no longer validates is dropped (logged).
- The OS-side "got it" beat after an answer is the OS's business (#26), not the app's.

## Limits

Per run (`sandbox.ts`, `DEFAULT_LIMITS`), each enforced and tested:

| Limit           | Default | Error                                                                     |
| --------------- | ------- | ------------------------------------------------------------------------- |
| wall time       | 5 s     | ran longer than 5000 ms (including awaited tool calls)                    |
| CPU             | 50 ms   | computed for more than 50 ms; is there a loop that never ends?            |
| memory          | 16 MB   | used more than 16 MB of memory (cannot be caught)                         |
| stack           | 256 KB  | the call stack got too deep (unbounded recursion?)                        |
| tool calls      | 50      | made more than 50 tool calls (even if the function catches the rejection) |
| params / result | 64 KB   | params / the result are larger than 65536 bytes as JSON                   |
| tool I/O        | 256 KB  | a tool call's arguments or result are larger than …                       |
| stuck           | —       | awaited something that can never finish                                   |

Elsewhere: the store 64 KiB, a manifest version 256 KiB, 8 widgets, 500 schedules per app, 4 KiB
of params per schedule, `tools.call` 3 deep and 20 per run, 40 functions and actions, 16,000
characters of code per function, 12 templates, 20 triggers, 10 loads.

A tool call the function did not `await` still finishes before the run ends; if it fails, the run
fails ("… (in a promise the function did not await)").

## Validation at save

`validate` (and `keep`, which validates first) returns every problem at once, one line each,
`<path>: <what to change>`:

1. **The static check** (`checkManifest`): shapes; each template with `validateWidget()` (paths
   under `/widgets/<name>`); the wiring: every function `on`, `triggers` and `loads` name exists,
   `on` keys name a template and an event it has (`choose` needs a Choice or PhoneOption, `toggle`
   a Toggle, `dismiss` a notice), `loads[].into` has a parent in `state`; action samples fit their
   params; tools used exist (`tools.http` does not; `tools[name]` is refused so grants can be
   read). Warnings: a Choice no `on` answers, hand-written grants, `arrangement`.
2. Sizes, and every trigger's and load's time form (the scheduler's own check).
3. Every function parsed: `/functions/fire/code: SyntaxError: … (line 2, column 11).`
4. **Test runs** on a draft (a copy of the store, a pretend screen and scheduler; nothing real is
   touched): each action with its `sample`; then, depth first, what it led to: a scheduled
   function with the params it was given, a shown template's `on` function with each answer its
   Choice offers (and a toggle, a dismiss); then every function not yet run, with its `sample`, a
   trigger's params, or `{}`. A failing run is an error:
   `/functions/fire: the test run with params {"id":"r1"} failed: TypeError: … (line 3, column 14). Fix the code, or give it a "sample" with params it can take.`
   A `screen.show` is checked against the template there and then, so a show with too long a
   text fails at save, not at 19:00.

For a kept app, test runs start from its current store (with the new version's added keys);
otherwise from the manifest's `state`.

## Lifecycle

- **Keep:** validate, save a new version (`<data dir>/apps/<id>/<n>.json`, newest 10 kept),
  create the store from `state` (a kept app keeps its store; top-level keys a new version's
  `state` adds are added), register triggers and loads (`trigger.<i>`, `load.<i>`; replaced only
  when they changed), redraw its widgets with the new templates, run the loads once.
  Schedules for functions the new version no longer has are cancelled.
- **Edit:** a JSON merge patch on the latest manifest (`{ "functions": { "fire": { "code": "…" } } }`;
  `null` removes a key), then keep. The id cannot change.
- **Pause:** its widgets leave the screen (remembered), its schedules wait, actions are refused.
  **Resume:** the widgets come back, what came due meanwhile fires once (late), the loads run.
- **Remove:** widgets, schedules, store, runtime record and every version go.
- **Restart:** apps come back from the data dir before the scheduler starts, so what came due
  while the hub was down fires once, late (`ctx.schedule.late`). A store that is missing or
  corrupt (set aside as `*.corrupt-<time>`) starts again from the manifest's `state`, and the hub
  logs `app <id>: no readable store; it starts again from the manifest's initial state`.

Per app the data dir holds `apps/<id>/<n>.json` (versions), `stores/<id>.json` (the store) and
`runtime/<id>.json` (`paused`, and the widgets it shows: template, key, state).

## Debug a run

- **Test-run one function** on a draft: `testRun(manifest | id, fn, params)` returns
  `{ run: { ok, result | error, logs, effects }, store }`: what it returned or the error with its
  line, its `console.log` lines, what it would have shown, dismissed, scheduled or cancelled, and
  the store after. Put `console.log(JSON.stringify(item))` in the code to learn a data shape.
- **Recent runs:** `runs(id)` (also `get(id).runs`, `list()[i].lastRun`): the last 20 per app,
  `{ at, fn, via, ok, ms, result | error, logs }`, in memory.
- **The hub log** prints every failed run (`app reminders: fire (schedule) failed: TypeError: …
(line 3)`), keeps, pauses, removes, and widgets it could not show.
- **The files:** `stores/<id>.json` is the store as JSON; `schedules.json` lists the entries
  (`owner: "app:<id>"`).

## The API (`AppRuntime`, for the MCP tools)

```ts
const apps = new AppRuntime({ hub, data, clock, log }); // serve() does this with a data dir
apps.start(); // before data.schedules.start()
await apps.validate(manifest); // { ok, errors, warnings, manifest, testRuns }
await apps.testRun(manifest | id, fn, params); // { ok, run, store } on a draft
await apps.keep(manifest); // { ok, id, version, validation } | { ok: false, error, validation }
await apps.edit(id, mergePatch); // the same
await apps.call(id, action, params); // { ok, result, logs } | { ok: false, error }
await apps.pause(id);
await apps.resume(id);
await apps.remove(id);
apps.list(); // [{ id, title, description, version, paused, grants, actions: [{ name, description, inputSchema }], showing, schedules, lastRun }]
apps.get(id); // manifest, versions, store, showing, schedules, runs
apps.runs(id);
```

Errors come back as data (`ok: false` with sentences for a model), never as exceptions.
