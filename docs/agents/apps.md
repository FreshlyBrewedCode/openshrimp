# Apps on the hub

An **app** is something the shrimp keeps doing without a model ([ADR 0007](../adr/0007-apps-on-the-hub.md)):
an assistant writes a manifest once, the hub validates and keeps it, and from then on the hub
runs its functions on a schedule, on device events and when an agent calls one of its actions.

- The format and the checks that need no sandbox: `packages/schema/src/app.ts`
  (`AppManifestSchema`, `checkManifest`, `checkParams`, `paramsJsonSchema`; Apache-2.0). JSON
  Schema: `packages/schema/generated/app.schema.json`.
- The runtime: `packages/hub/src/apps/` (`runtime.ts` the `AppRuntime`, `run.ts` one run and its
  tools, `validate.ts` validation and test runs, `sandbox.ts` + `quickjs.ts` the sandbox,
  `mcp.ts` the connections' tools for apps: caps, asks, calls, [below](#connections-toolsmcp)).
- The MCP tools for apps: `packages/hub/src/mcp-apps.ts` ([below](#the-mcp-tools)).
- **Reminders**, the first built-in app: `packages/hub/src/apps/builtin/reminders.json`, a
  manifest like any other ([below](#reminders)).
- The CLI: `openshrimp app list / show / pause / resume / remove / approve` ([below](#the-cli)).
- The test apps (`packages/hub/src/apps/test-apps.ts`): a Reminders app close to the built-in one,
  a small one with a toggle, a trigger and a load, a countdown with two actions, and **Mail
  count**, the example app on a connection ([below](#the-example-mail-count)).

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
      "schemaVersion": 2,
      "root": "widget",
      "elements": {
        "widget": {
          "type": "Widget",
          "props": { "status": "needs-you", "kind": "reminder" },
          "children": ["text", "choice", "label"]
        },
        "text": { "type": "Headline", "props": { "text": { "$state": "/text" } } },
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

| Field                  | What                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifestVersion`      | `1`                                                                                                                                                   |
| `id`                   | lower case, digits, dashes; ≤ 32. Stays the same across versions                                                                                      |
| `title`, `description` | ≤ 40 and ≤ 200 characters; shown in the apps list                                                                                                     |
| `state`                | the store's initial document: one JSON object, ≤ 64 KiB                                                                                               |
| `widgets`              | **templates**: widget specs ([design README](../design/README.md), the `show` tool's rules) whose `$state` reads the state each show passes. ≤ 12     |
| `functions`            | `{ code, description?, sample? }`: `code` is a function body (below); `sample` is the params for its test run at save                                 |
| `actions`              | functions agents call as tools: `{ description, params, code, sample }`. `sample` is required when there are required params                          |
| `triggers`             | `[{ run, at \| every, repeat?, params? }]`: declarative schedules, same forms as below                                                                |
| `loads`                | `[{ run, every, into? }]`: runs when the app starts and every N; the result goes into the store at `into`                                             |
| `on`                   | `{ "<template>.<choose\|toggle\|dismiss>": "<function>" }`: device events on the app's widgets                                                        |
| `arrangement`          | kept, not applied yet (a warning says so)                                                                                                             |
| `mcpSamples`           | `{ "<connection>/<tool>": { data?, text? } }`: what `tools.mcp.call` returns in a test run when the tool is not called for real                       |
| `grants`               | **derived** from the code when it is saved (`screen`, `store`, `schedule`, `mcp:<connection>/<tool>`); written by hand it is replaced, with a warning |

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
  `test`. A run from a schedule has `schedule: { id, due, late, retry }` (`late`: a minute or
  more after `due`, e.g. after a restart; `retry`: this firing ran before and did not finish,
  [below](#schedules-fire-at-least-once)).
- `console.log` (and `info`, `warn`, `error`) is collected, 50 lines per run: in a test run's
  result and in `runs(id)`. Nothing is printed.
- No network, file system, timers, `fetch`, `process` or host globals. Return JSON (or nothing).

**A run is all or nothing.** The function works on a copy of the store; `screen` and `schedule`
calls are checked when made (an error points at that line) but only recorded. When it returns,
its schedule changes are saved (one write), then the store (one write), then its widgets are shown
and dismissed in order. When it throws, a limit hits, or its schedules cannot be saved (the app's
own schedules are full), nothing happened. A crash between the two writes leaves a schedule whose
item is gone (the function finds nothing), never an item without its schedule. Runs of one app take turns, so each sees the store as the last one left
it.

### Tools

| Tool                                                     | Does                                                                                                                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools.store.get(path?)`                                 | the value at a JSON Pointer (`"/items/0/text"`; `""` or none: the whole store), or `undefined`                                                                                                                      |
| `tools.store.set(path, value)`                           | set it; objects on the way are created; `"/items/-"` appends to an array. Over 64 KiB is refused                                                                                                                    |
| `tools.store.patch(path, value)`                         | JSON merge patch at the path: objects merge, `null` deletes a key                                                                                                                                                   |
| `tools.screen.show(template, { key?, state? })`          | create or replace the widget for this template and key (default key `"main"`); returns `{ id }`                                                                                                                     |
| `tools.screen.dismiss(key, template?)`                   | take the app's widgets with this key (of one template, or all) off the screen                                                                                                                                       |
| `tools.schedule.at(when, fn, params?, { id?, repeat? })` | run `fn` at `when`: epoch ms, ISO 8601, `"+30m"`, `"19:00"`; with `repeat: "daily" \| "weekdays"` every day. Returns the id                                                                                         |
| `tools.schedule.once(when, fn, params?, { id? })`        | the same, never repeating (reads well for a snooze)                                                                                                                                                                 |
| `tools.schedule.every(interval, fn, params?, { id? })`   | every `"5m"`, `"2h"` or N seconds (at least 10 s)                                                                                                                                                                   |
| `tools.schedule.cancel(id)`                              | remove one; true when it existed                                                                                                                                                                                    |
| `tools.schedule.get(id)` / `tools.schedule.list()`       | one of the app's schedules / all of them, soonest first: `{ id, fn, next, at?, repeat?, every?, params? }` (`next` in epoch ms; this run's own calls count)                                                         |
| `tools.call(fn, params?)`                                | run another function of the app in the same run (same store copy, same all-or-nothing); returns its result. At most 3 deep, 20 per run, one at a time, 50 ms CPU for all of them; await it before writing the store |
| `tools.mcp.call(connection, tool, args?)`                | a tool of one of the hub's connections, both names as string literals; returns `{ data, text }` ([below](#connections-toolsmcp)). **Not** all or nothing: the call happens when it is made                          |

The schedule forms and rules (time zone, DST, firing after a restart) are the hub's scheduler's:
[hub.md, Schedules](hub.md#schedules). Give a schedule an `id` (an item's id) to cancel or
replace it without storing anything; ids starting with `trigger.` or `load.` belong to the
manifest's own triggers and loads. A function has only the tool namespaces the app was granted;
`tools.call` needs no grant.

### Schedules fire at least once

A firing is not lost when its run does not finish (#55):

- **Marked, then settled.** Before a scheduled run starts, its entry is marked as firing in the
  app's schedule file (`attempt: { due, tries, firing: true }`). Only when the run has succeeded
  is a one-off removed and a repeating entry moved to its next time. A run that replaced or
  cancelled its own entry (a snooze, a self-schedule) leaves it as it left it.
- **A kill or a crash** during the run: at the next start the entry is still marked, so it fires
  again, with `ctx.schedule.late` and `ctx.schedule.retry` true.
- **A failed run** (it throws, hits a limit, its writes are refused, or the hub fails outside
  the sandbox) is tried again after **30 s**, then after **2 min**: **3 tries** in all, the
  first due time kept (`ctx.schedule.due`). Each failure is in the run log and the hub log.
- **Then it is missed, never dropped.** A one-off is **parked**: kept with `parked` and
  `missed: { due, at, tries, error }`, it no longer fires. A repeating entry records `missed` and
  goes on at its next time. A missed firing shows in `app_list` (`missed`), `app list` / `app
show`, `AppRuntime.list()[i].missed`, `tools.schedule.get/list` (`missed`, `parked`), and as a
  note in the run log (`note`, with `ok: false`). A run that the hub was killed in three times
  is given up the same way ("the hub stopped during its run 3 times").
- **A change brings it back:** `keep` or `edit` (a new version, repair through the model) gives
  every parked firing of the app another chance: it fires right away, `late`, with fresh tries.
  Scheduling the same id again or cancelling it also clears it.
- **So scheduled functions must be idempotent:** a second run with the same params must do
  nothing new (look the item up and return when it is gone or handled; show and schedule with
  fixed keys and ids). Validation runs each scheduled function twice ([below](#validation-at-save))
  and the guide tells the model. Reminders' `fire`, `answer` and `clear` are (a test runs each
  twice). Device events and action calls are not retried: they are answered once.

**No tight loops.** A one-off fires at least **1 s** after it was scheduled (`MIN_ONCE_MS`;
`schedule.once(0, …)` (a past time) from the function it runs is once a second, not ~110 times), and each
app starts at most **60 scheduled runs a minute** (`MAX_RUNS_PER_MINUTE`): the rest wait, none
are dropped, and the app's run log and the hub log get one line ("more than 60 scheduled runs
within a minute: the next ones wait"), again only after all its due firings have run. `every`
keeps its 10 s floor. Device events and action calls are not counted.

### Widgets from templates

- The widget id is `<app>.<template>.<key>` (`reminders.due.r1`; hashed when longer than 64), so
  two reminders due at once are two cards, and a show of the same template and key replaces the
  widget in place (a value change goes out as a patch).
- The widget's state is the template's own `state` with the show's `state` over it (top-level
  keys). It must hold every `$state` path the template binds.
- **A countdown known only at run time** (#96): a time value's times may be bound,
  `{"$countdown": {"$state": "/end"}}`, `{"$progress": {"$state": "/start"}, "to": {"$state":
"/end"}}`. At define time the binding is checked by shape (and by value where the template's
  own state seeds it); at each show the state must hold an ISO 8601 time there, or the show
  fails with the path and what to put there. The hub reads the times before the widget reaches
  a device, so the device gets timestamps and ticks by itself: no `every("1m")` re-show. The
  guide's second example is a pomodoro built this way (`POMODORO_EXAMPLE` in `guide.ts`).
- **What a template cannot bind** (#96): the root's props. The hub reads the root (status,
  surface, mark) to place the widget and wake the screen before it reads the state, and `on
"<t>.dismiss"` is checked against the status at define time, so a bound status is refused with
  the fix: one template per status. Template names and element keys stay `ELEMENT_KEY` (they are
  part of the widget id and of `on` keys); a camelCase name is refused with the name to write
  (`breakAsk` → `break-ask`) rather than renamed, so the code's `show("…")` and `on` keys never
  silently disagree with the template.
- The widgets belong to `app:<id>`. The assistant (compose grant) can still `update` them and
  put them away (`put_away`) and sees them in `list`; a widget dismissed by anyone is forgotten
  by the app. One put away while alive (ADR 0017) is hidden on the shelf: the app hears nothing,
  its widget stays live and comes back when it wants the user (an `ask` from the app, a notice).
- An app shows at most **8** widgets at once.
- **After a hub restart** the runtime puts back the widgets the app was showing, with the state
  it last gave them (a toggle's new state included). No code runs for that: the screen comes back
  as it was. A widget whose template no longer validates is dropped (logged).
- The OS-side "got it" beat after an answer is the OS's business (#26), not the app's.

## Limits

Per run (`sandbox.ts`, `DEFAULT_LIMITS`), each enforced and tested:

| Limit           | Default | Error                                                                                                                                                               |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| wall time       | 5 s     | ran longer than 5000 ms (including awaited tool calls); 60 s for a run that may call `tools.mcp`, not counting the wait for an ask ([below](#connections-toolsmcp)) |
| CPU             | 50 ms   | computed for more than 50 ms; is there a loop that never ends?                                                                                                      |
| memory          | 16 MB   | used more than 16 MB of memory (cannot be caught)                                                                                                                   |
| stack           | 256 KB  | the call stack got too deep (unbounded recursion?)                                                                                                                  |
| tool calls      | 50      | made more than 50 tool calls (even if the function catches the rejection)                                                                                           |
| params / result | 64 KB   | params / the result are larger than 65536 bytes as JSON                                                                                                             |
| tool I/O        | 256 KB  | a tool call's arguments or result are larger than …                                                                                                                 |
| stuck           | —       | awaited something that can never finish                                                                                                                             |

Elsewhere: the store 64 KiB, a manifest version 256 KiB, 8 widgets, 500 schedules per app and
256 KiB of them (its own file: one app that fills its schedules gets "could not save: the
schedules of app:<id> are full (… bytes, at most 262144); cancel some first" in its run, and no
other app notices), 4 KiB of params per schedule, 60 scheduled runs a minute per app, `tools.call` 3 deep and 20 per run (one at a time, sharing one 50 ms CPU budget), 40 functions and actions, 16,000
characters of code per function, 12 templates, 20 triggers, 10 loads.

A tool call the function did not `await` still finishes before the run ends; if it fails, the run
fails ("… (in a promise the function did not await)").

## Connections: `tools.mcp`

Apps reach the hub's **connections** (the outside services the owner added,
[hub.md](hub.md#connections-openshrimp-connection)) through one tool (#139, ADR 0007 and 0008).
Code: `apps/mcp.ts` (caps, asks, calls), `run.ts` (the bridge in the sandbox), `validate.ts`
(test runs), `connections/for-apps.ts` (the connections as apps see them).

```js
const r = await tools.mcp.call("mail", "list_unread", { max: 50 });
const mails = Array.isArray(r.data) ? r.data : [];
```

- **The bridge:** the call crosses the sandbox as JSON like any tool; the hub's MCP client makes
  it and adds the credential (from the secret store), so nothing secret enters the sandbox. It
  returns `{ data, text }`: `data` is the tool's `structuredContent`, or its text parsed as JSON
  when it is JSON, else `null`; `text` its text parts. A tool's own error throws
  `"<connection>/<tool>: …"` (the function may catch it).
- **Grants per tool,** read from the code: each `tools.mcp.call("<connection>", "<tool>", …)`
  with both names as string literals is the grant `mcp:<connection>/<tool>`. Any other use of
  `tools.mcp` (a variable for a name, `const m = tools.mcp`) is refused at save, and the bridge
  checks the grant again on every call (`this app may not call mail/send_mail: its code names …`).
  Saving also checks that the connection and the tool exist (an error naming what there is); a
  connection that cannot be reached at save is a warning. Never approved automatically
  ([Grants](#grants)).
- **Approvals at run time follow the tool's setting** (`openshrimp connection allow | ask`): a
  tool set to **runs** runs; one set to **asks** shows the app's **own ask**: an orange needs-you
  card owned by the app (`<app>._ask.<connection>.<tool>`, an id no template can make), the app's
  kind icon, "May I mark read?", No / Yes, the app's title as the name, the arguments in the
  Detail line. It is answered like any outside action
  ([hub.md](hub.md#connections-openshrimp-connection), `mayApproveOutside`): a Yes counts from
  **`openshrimp app answer <id> yes`** on the hub's machine and from a **paired shrimp on an
  encrypted link**; a No from anyone who may answer. **No answer in 60 s is a No.** An agent that
  changes the card (the compose grant can) does not change its meaning: the hub compares the
  card with what it showed before it takes an answer, and shows it again.
- **An unencrypted shrimp's Yes** (today's version 2 board, the simulator under `--dev`): the
  button fills for a moment, that shrimp gets the calm bubble "I can't take a Yes over this
  link.", and the card comes back unanswered with "Yes from a paired shrimp or the hub" in its
  Detail line; the question stays open for an answer that counts (or the time-out).
- **A press is the consent for one call:** a run started by the user pressing a button of the
  app's **own** widget on a shrimp whose Yes counts (encrypted and paired) may make **one** call
  of a tool that asks without asking again (the audit line says "pressed on its widget").
  Pressed on any other shrimp, the app's ask follows. **Only on the widget as the app drew it**
  (#140's review): an agent with the compose grant (the brain) may change any widget, so a press
  on one changed since the app drew it is no consent (logged: "changed since the app drew it"),
  and the app's ask follows.
- **An approved app's results count as a connection's content for the brain:** while any app may
  call a connection's tool (an approved `mcp:` grant), the brain's `WebFetch` asks in every
  session, since the app's widgets (`list`), `app_call`, `app_test` and `app_list` can carry a
  mail's text to it.
- **Scheduled runs do not nag:** at most one open ask per app and tool (another run that hits
  it while it is open is "not allowed this time" at once); a No or a time-out from a run nobody
  started (a schedule, a load) keeps that tool quiet for such runs for 30 minutes. A held call
  (not allowed, a cap, a problem below) fails the run when the function does not catch it, but
  **the firing is settled, not tried again** (the run log's note says so): no retry storm, no
  missed firing. So scheduled functions and loads should use read tools only; writes belong
  behind a Choice on the app's own card. The guide tells the model so.
- **An app that reaches a device or sensor of the home** ([home.md](home.md)) is the hub's own assistant's and the
  user's: another agent's token may not call, test or change it.
- **Not all or nothing:** a call happens when it is made. A function that calls a tool and then
  fails has still called it, and a retried firing calls it again: keep scheduled functions
  idempotent, and make the call before the store and screen changes that depend on it.
- **An audit line per call** in the hub log, as for the brain's:
  `audit: connection mail/list_unread: app mail-count (load), runs → done in 12 ms`; never the
  arguments or the result.

### Caps

One place: `MCP_LIMITS` in `apps/mcp.ts`.

| Cap                                      | Value  | When it hits                                                                                       |
| ---------------------------------------- | ------ | -------------------------------------------------------------------------------------------------- |
| calls per run (with its `tools.call`)    | 10     | the call throws "a run may call connections' tools at most 10 times" (a bug in the app: not held)  |
| calls per hour, per app and connection   | 60     | held: "not allowed this time: the app called mail 60 times in the last hour … (next in N minutes)" |
| calls per hour, per connection, all apps | 120    | held: the same, "for all apps together"                                                            |
| one call                                 | 30 s   | the connection "did not answer in 30 s": a problem (below)                                         |
| one result into the sandbox              | 512 k  | characters of text plus structured content; the call throws "its result is too large for an app"   |
| a run that may call `tools.mcp`          | 60 s   | wall time, not counting the wait for an ask (at most 60 s more)                                    |
| an ask                                   | 60 s   | no answer is a No                                                                                  |
| quiet after a No from a scheduled run    | 30 min | that tool does not ask again from scheduled runs                                                   |

A load every five minutes is 12 calls an hour; ten apps polling one mail server that often stay
at the connection's 120.

### Test runs never touch the world

At save (and `app_test`), `tools.mcp.call` is `AppMcp.testCall`:

- a **read** tool (the server's `readOnlyHint`) set to **runs** is called **for real** only when
  the kept app with this id has that grant **approved** (so `app_test` on a kept, approved app is
  the way to look at a real result: `console.log(JSON.stringify(r.data))`);
- everything else returns the manifest's **`mcpSamples["<connection>/<tool>"]`**; a tool that
  changes things is **never** called (without a sample it returns `{ data: null, text: "" }`);
- a read tool with no sample, not approved, fails the test run with the fix: give `mcpSamples`
  (the brain looks at a real result with `connection_call` and copies its shape);
- each call is an effect of the test run: `{ mcp: "mail/mark_read", args, ran: "no: …" }`.

### Failures a person can fix

A connection removed, a tool the server no longer has, a missing secret, a refused credential, a
server that is down or does not answer in time, access taken back (`app revoke`): the hub owns
that state, not the app.

- The app's **calm** widgets are drawn **stale**: a quiet notice (the calm surface) with the
  **warning** badge, the last value as it was, and "mail: fix at the hub" in the Detail
  line (full screen; the problem itself is in `app_list` and `app list`). Needs-you and notice
  widgets stay as they are.
- `app_list` has one line, `problem: "mail: … (the fix). Its widgets show it; the user fixes this
at the hub, not you"`; `openshrimp app list` and `app show` print it (the runtime record keeps
  it across a restart, as `problems`; a hub before #139 ignores the field).
- The run that hit it is held: a scheduled firing is settled, not retried; the next firing tries
  again. The first call to that connection that works clears it (`app mail-count: mail works
again`), and the widgets are drawn as before.

### The example: Mail count

`mailCountApp()` in `test-apps.ts`: the unread mail of the connection `mail` as a Value (calm,
kind `mail`, "Unread mail"), refreshed by a load every five minutes (`list_unread`, a read tool:
it never asks), and an orange card (the subject as the Headline, the sender's name as the
Label, Seen / Mark read) when a mail from the chosen sender (`watch` action) arrives. "Mark read"
calls `mark_read`, which changes things: it asks, unless the press came from a paired shrimp on
an encrypted link. `apps/mail-count.test.ts` builds it through the MCP tools against the fake
server of #129 (a real stdio process), approves it with the CLI, lets the schedule refresh it
with no model configured, answers the ask with `app answer`, and removes the connection to see
it stale; `apps/mcp.test.ts` covers the bridge, the grants, the approvals, the caps, the
test-run rule and the failure states.

**Existing apps are untouched:** an app that does not call `tools.mcp` derives the same grants,
validates, runs and writes the same files as before (`mcp.test.ts` checks the built-in Reminders
and the guide's pomodoro, shaped like a user-made app: the runtime record has only the fields a
hub before #139 reads). An app that does call `tools.mcp`, read by a hub before #139, is listed
as broken (its grants and `tools.mcp` do not check there) with its store and schedules kept;
this hub runs it again.

## Validation at save

`validate` (and `keep`, which validates first) returns every problem at once, one line each,
`<path>: <what to change>`:

1. **The static check** (`checkManifest`): shapes; each template with `validateWidget()` (paths
   under `/widgets/<name>`); the wiring: every function `on`, `triggers` and `loads` name exists,
   `on` keys name a template and an event it has (`choose` needs a Choice or PhoneOption, `toggle`
   a Toggle, `dismiss` a notice), `loads[].into` has a parent in `state`; action samples fit their
   params; tools used exist (`tools.http` does not; `tools[name]` is refused so grants can be
   read; `tools.mcp` only as `tools.mcp.call("<connection>", "<tool>", …)`). Warnings: a Choice no
   `on` answers, hand-written grants, `arrangement`, an `mcpSamples` key no call uses. Then the
   connections and tools the grants name exist on this hub (#139).
2. Sizes, and every trigger's and load's time form (the scheduler's own check). A trigger whose
   one-off `at` has passed is a warning (it would fire once, right after the keep).
3. Every function parsed: `/functions/fire/code: SyntaxError: … (line 2, column 11).`
4. **Test runs** on a draft (the manifest's `state`, a pretend screen and scheduler; nothing real is
   touched): each action with its `sample`; then, depth first, what it led to: a scheduled
   function with the params it was given, a shown template's `on` function with each answer its
   Choice offers (and a toggle, a dismiss); then every function not yet run, with its `sample`, a
   trigger's params, or `{}`. A failing run is an error:
   `/functions/fire: the test run with params {"id":"r1"} failed: TypeError: … (line 3, column 14). Fix the code, or give it a "sample" with params it can take.`
   A `screen.show` is checked against the template there and then, so a show with too long a
   text fails at save, not at 19:00.
5. **Twice:** each function a schedule runs (scheduled by a test run, or a trigger's or load's
   `run`) runs a second time with the same params on a copy of the draft. A second run that
   fails, or changes the store, the screen or the schedules again, is a **warning** (not an
   error): `/functions/nudge: run a second time with params {} it changed the store, the screen or the schedules again. A schedule can fire twice …`.

Test runs always start from the manifest's `state`, never from the user's store, screen or
schedules: a new version of a kept app (an `app_edit`, a repair, a built-in upgrade) validates the
same whatever the app holds, so samples are written against `state` (an `add` before the `remove`
of `{"id":"r1"}`). Keeping then carries the user's store over. `app_test` on a kept app's id is
the way to try a function on its live data (on a copy).

## Lifecycle

- **Keep:** validate, save a new version (`<data dir>/apps/<id>/<n>.json`, newest 10 kept),
  create the store from `state` (a kept app keeps its store; top-level keys a new version's
  `state` adds are added), register triggers and loads (`trigger.<i>`, `load.<i>`; replaced only
  when they changed), redraw its widgets with the new templates, run the loads once.
  Schedules for functions the new version no longer has are cancelled. Grants are approved
  ([Grants](#grants)); an app with a grant still waiting is kept but does not run.
- **Edit:** a JSON merge patch on the latest manifest (`{ "functions": { "fire": { "code": "…" } } }`;
  `null` removes a key), then keep. The id cannot change.
- **Pause:** its widgets leave the screen (remembered), its schedules wait, actions are refused.
  **Resume:** the widgets come back, what came due meanwhile fires once (late), the loads run.
- **Remove:** widgets, schedules, store, runtime record and every version go.
- **Restart:** apps come back from the data dir before the scheduler starts, so what came due
  while the hub was down fires once, late (`ctx.schedule.late`), and a run the hub died in fires
  again ([above](#schedules-fire-at-least-once)).
- **Broken:** an app whose latest version no longer passes the static check at start (a corrupt
  file, rules a hub upgrade tightened, such as a new catalog) is **not dropped**. It stays in
  `list()` / `app_list` / `app list` with `state: "broken"` and its errors (`<path>: <what to
change>`); its store, widget record and schedules are kept, and nothing runs: no schedules fire
  (they wait, as for a paused app), actions, test runs, pause and resume answer that it is broken
  and how to repair it. `app_edit` repairs it (a merge patch on the stored version, validated
  like any edit) or `app_keep` a whole manifest; the store stays, its widgets come back, what came
  due fires late. `app_remove` removes it. **Catalog version 2 (#65):** an app a user kept with
  version-1 templates is broken after the upgrade, with errors that say what changed
  (`/widgets/card/schemaVersion: Template "card": schemaVersion is 1; this catalog reads
schemaVersion 2. Version 2 changed: a Shrimp is now kind "agent" on the Widget, a Result is
mark on the Widget, Label and Value lost "short", and a phrase or a question goes in a Headline
instead of a Value.`, one line per element to change); one `app_edit` with the templates in
  version 2 repairs it (`upgrade.test.ts` does exactly that on a data dir written by `main`'s
  hub). An **older release of a built-in** that a new catalog no longer reads is not a bug: the
  hub logs `app reminders: built-in release 2 does not check with this hub; release 3 replaces
it, the user's store is kept`, then `built-in release 3 installed over release 2`; items,
  schedules and the cards on screen stay (the cards are redrawn from the new templates). Any
  other broken **built-in** is a hub bug: the hub logs
  `ERROR: the built-in app reminders (version n) does not check, a bug in the hub …`, keeps the
  user's store and installs its own release over it at start (the installer treats a broken
  built-in as not installed); if the hub's own release does not check either, it logs `ERROR: …
was not installed, a bug in the hub; <what stays>. <n> errors:` and then each error whole on
  its own `ERROR:   <path>: …` line (a viewer such as `systemctl status` cuts long lines at the
  terminal's width; `journalctl -o cat` shows them whole), and the app stays broken with the store
  untouched. The same goes for an upgrade that does not validate: the older release keeps running. A store that is missing or
  corrupt (set aside as `*.corrupt-<time>`) starts again from the manifest's `state`, and the hub
  logs `app <id>: no readable store; it starts again from the manifest's initial state`.

Per app the data dir holds `apps/<id>/<n>.json` (versions), `stores/<id>.json` (the store),
`schedules/app.<id>.json` (its schedule entries) and `runtime/<id>.json` (`paused`, the approved
grants, the built-in release, and the widgets it shows: template, key, state). `requests/` holds what the CLI asked a hub to do ([The CLI](#the-cli)).

## Debug a run

- **Test-run one function** on a draft: `testRun(manifest | id, fn, params)` returns
  `{ run: { ok, result | error, logs, effects }, store }`: what it returned or the error with its
  line, its `console.log` lines, what it would have shown, dismissed, scheduled or cancelled, and
  the store after. Put `console.log(JSON.stringify(item))` in the code to learn a data shape.
- **Recent runs:** `runs(id)` (also `get(id).runs`, `list()[i].lastRun`): the last 20 per app,
  `{ at, fn, via, ok, ms, result | error, logs, note? }`, in memory. A `note` is not a run but
  what the scheduler did: a missed firing, firings that wait for the rate budget. A failure of
  the hub's own outside the sandbox is a failed run too ("the hub failed running it: …"),
  recorded and logged.
- **The hub log** prints every failed run (`app reminders: fire (schedule) failed: TypeError: …
(line 3)`), keeps, pauses, removes, and widgets it could not show.
- **The files:** `stores/<id>.json` is the store as JSON; `schedules/app.<id>.json` lists the
  app's entries, with `attempt` (a firing under way or waiting for a retry), `missed` and
  `parked`.

## The MCP tools

Every app tool needs the token's **compose** grant (the assistant role); a watched token sees
none of them. With a data dir the hub adds them after the screen tools. As a model sees them
(sizes: JSON of the tool definition; tokens counted with `@anthropic-ai/tokenizer`, the legacy
Claude tokenizer, so they are relative, not exact for today's models):

| Tool                        | Arguments                               | Does                                                                                                                                                         | Tokens |
| --------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -----: |
| `app_list`                  |                                         | the kept apps: what each does, its actions with params (`(text: string ≤40, at: string, …) …`), paused, broken (what to fix), missed firings, the last error |     64 |
| `app_call`                  | `app`, `action`, `params?`              | call any action of a running app; its answer, or an error to fix                                                                                             |    145 |
| `app_define`                | `manifest`                              | validate and test-run; nothing kept. Errors as `<path>: <what to change>`, with code lines                                                                   |     85 |
| `app_test`                  | `app`, `function`, `params?`, `show?`   | run one function of the caller's draft (or a kept app) on a scratch copy: result, logs, effects, store; `show` previews its widgets as the caller's own      |    141 |
| `app_keep`                  | `id` (the caller's draft) or `manifest` | keep it (a new version); the answer says what it may do and how to call its actions                                                                          |    105 |
| `app_edit`                  | `id`, `patch`                           | a JSON merge patch on the latest manifest, kept as a new version                                                                                             |    103 |
| `app_pause`                 | `id`, `resume?`                         | pause or resume                                                                                                                                              |     72 |
| `app_remove`                | `id`                                    | remove it with its data                                                                                                                                      |     62 |
| `reminders_add`             | `text` (≤ 40), `at`, `repeat?`          | Reminders' `add` ([below](#reminders))                                                                                                                       |    195 |
| `reminders_remove`, `_list` | `id` / none                             | Reminders' `remove` and `list`                                                                                                                               | 64, 57 |

The manifest format is `guide {"topic": "app"}`'s answer (the screen tool `guide`,
[hub.md](hub.md#mcp-tools); `app_guide`, its old name, is still answered): the manifest, the
tools, an example ([guide.ts](../../packages/hub/src/apps/guide.ts)), about 1,800 tokens
(estimated; #55 added the part on schedules; #139 the part on `tools.mcp`, about 700 more),
only when called.

The eight app tools come to about 780 tokens, Reminders' three action tools to about 320, the
instructions to about 200: some 1,300 tokens in every assistant session. The whole session,
`show` and the other screen tools included, is about 2,500 ([hub.md](hub.md#what-a-session-carries)).

**Why this shape** (measured with Reminders plus two more apps, seven actions):

- **One tool per action** costs about 50–200 tokens each (seven actions: 540) and nothing more
  at call time: one call, typed params, the app's own words. "Remind me at 7" is one
  `reminders_add`.
- **A generic pair** (`app_list` + `app_call`) costs 224 tokens flat, but each use needs an
  `app_list` first (about 390 tokens of answer with three apps, growing with every app) and a
  second call; models also do worse with untyped `params`.
- **So both:** running apps' actions are tools of their own up to `ACTION_TOOL_BUDGET` (8),
  built-in apps first, then by id; `app_list` + `app_call` reach the rest. They are also needed
  for an app kept in the current session: a client reads the tool list once, and this stateless
  server cannot announce a change, so a new app's actions become tools in the next session.
  An action called by its tool name is served even past the budget or when its app is paused (the
  answer then says it is paused), since a client may hold an older list.
- **The building tools stay few and short**, and the manifest format is not in any description:
  it is `guide`'s answer for the topic `app`, which costs nothing in sessions that never build an
  app.

Tool names are `<app id with - as _>_<action>`; a name that would shadow another tool or is
longer than 64 characters gets no tool of its own (`app_call` still reaches it). A paused app, or
one waiting for approval, has no action tools. Two apps' actions never share a name: `keep`
refuses an action whose tool name another kept app's action has (`a-b` + `c` and `a` + `b_c` are
both `a_b_c`): `/actions/b_c: its tool name would be "a_b_c", which the app "a-b"'s action "c"
already has. Rename the action, or give the app another id.` Data from before that check is
settled the same way in the tool list and in a call: running apps first, built-in apps first,
then by id; the first takes the name, the other is reached with `app_call`.

**Drafts:** `app_define` remembers a valid manifest for the calling token (in memory, six hours,
twenty in all), so `app_keep {"id"}` does not resend it. Another token cannot keep your draft.

**The MCP instructions** (`instructions()` in `mcp.ts`) make any client the shrimp assistant in
a few lines: what the shrimp is, compose the screen sparingly, read it with `list` before
changing others' widgets, and for anything that should keep going use an existing app's action
first (`reminders_add`; one app, many items), build a new app only when none fits and the user
wants it kept, then tell them what it may do.

## Reminders

The first built-in app, a manifest in the repo
([`builtin/reminders.json`](../../packages/hub/src/apps/builtin/reminders.json), validated in a
test with the same `validate` as any app). One app for every reminder.

| Action   | Params                                                                                                                                                                                                                                     | Answers                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `add`    | `text` (≤ 40, the Headline's limit), `at`: `"19:00"` (today, or tomorrow if past; `"7:00"` works), `"+30m"` / `"+1h30m"` (from now: "in 15 minutes" goes as `"+15m"`), ISO 8601; `repeat?`: `daily` or `weekdays` (with `at` as `"hh:mm"`) | `{ id, text, fires: "today at 19:00 (in 60 minutes)", repeats?: "every day at 19:00" }`                                                  |
| `remove` | `id`                                                                                                                                                                                                                                       | `{ removed, text }`: off the screen, its schedules cancelled; an unknown id is an error                                                  |
| `list`   |                                                                                                                                                                                                                                            | `{ now: "Monday 18:00", reminders: [{ id, text, next?: "tomorrow at 09:30", repeats?, status? }] }` (`status`: on the screen, or missed) |

- **When it fires** (no model running): an orange needs-you card of kind `reminder` (the bell),
  Headline = the text, Choice Later / Done, Label "Reminders". Two due at once are two cards.
- **Done:** the card goes; a white notice with the check badge (Headline = the text, Label
  "Reminders") shows for ten minutes, then clears itself. A one-off reminder leaves the store; a
  repeating one stays and fires again at its next time.
- **Later:** the card goes and comes back in 30 minutes (schedule `<id>.later`).
- **Times** are the hub's local zone, in words: "today at 19:00", "tomorrow at 07:30", "Friday
  at 17:00", "Thursday 24 Dec at 09:00", with "(in N minutes)" when it is within two hours. A
  time that has passed, `repeat` without `"hh:mm"`, an empty text and more than 100 reminders are
  refused with a sentence.
- Everything survives a restart: the store, the schedules, an open card or check. A reminder
  whose `fire` did not finish (a kill, a failed run) fires again; one that failed three times is
  listed with `status: "missed: …"` (release 2).

**Built-in apps** (`builtins.ts`) are installed when the hub first starts with a data dir and
upgraded when the hub carries a newer `release`: the upgrade is a new version, so the user's
items stay. They can be paused, never removed, and `keep` / `edit` / `app_define` refuse their id (the
assistant can always count on them). The ids are reserved from the moment the runtime starts
(`AppRuntimeOptions.builtins`), so nothing can be kept under `reminders` in the first start's
window before the installer has run. Changing `reminders.json` means bumping its `release` and
`sha256` in `builtins.ts`; a test fails until both are updated.

## Grants

Grants are derived from the code (`tools.screen` → `screen`, …) and approved at keep:

- **Wave 1:** `screen`, `store` and `schedule` (`AUTO_GRANTS`) are approved automatically. The
  `app_keep` answer says in words what the app may do ("show its own widgets on the screen, keep
  its own small store of data and run its functions at times it sets"), and the assistant tells
  the user.
- **Anything else** (a connection's tool, `mcp:<connection>/<tool>`, #139) leaves the app kept
  but **waiting**: it does not run (no schedules, events or loads, actions refused) until
  `openshrimp app approve <id>`. `app_keep` says so in words ("read from mail (list unread mail)
  and act in mail: mark read"), for the assistant to tell the user. A new version that uses a
  new grant waits again; approved grants stay approved. The PWA takes this over later.
- **Taken back:** `openshrimp app revoke <id>` removes every approved grant beyond the automatic
  ones: the app waits again, its widgets stay on the screen drawn stale, and `app_list` says
  "its access to mail was taken back (openshrimp app approve <id>)".
- Approvals live in `runtime/<id>.json` (`approved`).

## The CLI

```sh
nix develop -c bun run hub app list   [--data-dir <dir>]   # every app: state, what it may do, actions
nix develop -c bun run hub app show reminders               # grants, actions, triggers, schedules (local time), widgets, files
nix develop -c bun run hub app pause <id>                   # widgets leave, schedules wait, actions refused
nix develop -c bun run hub app resume <id>
nix develop -c bun run hub app remove <id>                  # built-in apps: refused (pause them)
nix develop -c bun run hub app approve <id>                 # approve every grant its latest version uses
nix develop -c bun run hub app revoke <id>                  # take back its connections' tools: it waits, its widgets show it
nix develop -c bun run hub app answer <id> yes|no [mail/send_mail]   # answer its open ask (a tool that asks first)
```

- **Reading** (`list`, `show`) looks at the data dir's files; no hub needed. `list` shows a
  broken app as `broken` with its first errors, and counts missed firings; `show` lists each
  error, parked schedules and missed firings (due time, tries, error).
- **Changing** goes through the hub, so its memory and its files never disagree: the CLI drops a
  request into `<data dir>/requests/`, a running hub picks it up within half a second, applies it
  with the same `AppRuntime` calls as the MCP tools and writes the result, which the CLI prints
  (`Paused "water".`). With no hub running the CLI says so after three seconds and the request
  waits: the hub applies it when it next starts with that data dir (`app list` shows it as
  queued).

## Try it by hand

With temp dirs and a free port (never the real `~/.config/openshrimp`, `~/.local/share/openshrimp`
or port 7970):

```sh
D=$(mktemp -d)
nix develop -c bun run hub token create --name try --role assistant --config-dir $D/config   # note the token
nix develop -c bun run hub serve --port 7972 --config-dir $D/config --data-dir $D/data       # "apps reminders"
```

In another terminal, a small helper and the playtest's first half:

```sh
TOKEN=osh_...
mcp() { curl -s http://127.0.0.1:7972/mcp -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d "$(printf '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"%s","arguments":%s}}' "$1" "${2:-{\}}")"; echo; }
mcp reminders_add '{"text":"Take out the trash","at":"+1m"}'   # → "fires": "today at 18:19 (in 1 minute)"
mcp reminders_list
mcp list                                                       # a minute later: reminders.due.r1, needs-you
```

Answer on the simulator (`bun run lab`, Hub mode with `?hub=ws://127.0.0.1:7972/device`), or
with any WebSocket client: send a `hello` (see [hub.md](hub.md#other-endpoints)), then
`{"t":"event","kind":"choose","widget":"reminders.due.r1","element":"choice","value":"done"}`.
`mcp list` then shows `reminders.done.r1` (white, a check) and `mcp reminders_list` no longer
has r1. Stop the hub (Ctrl+C), start it again: the check is still there.

Then build an app: `mcp guide '{"topic":"app"}'`, `mcp app_define '{"manifest":{…}}'` (try a mistake: the
error names the path and line), `mcp app_keep '{"id":"…"}'`, `mcp app_call '{"app":"…","action":"…"}'`,
and `nix develop -c bun run hub app list --data-dir $D/data`. With Claude Code as the assistant
(`connect claude-code --role assistant`) the same happens by asking: "remind me at 7 to take out
the trash", "always show me a countdown to Friday 17:00". Stop the hub and delete `$D` when done.

## Known limits

- **The approval channel is not the user's alone yet:** `openshrimp app approve` and `app answer`
  work through request files in `<data dir>/requests/`, which any process of the user's account
  can write, the agent's own shell included. With the connections' tools (#139) this matters now:
  it is the same fence as `openshrimp say --yes` (the local key in the data dir), so the brain's
  fence (its shell asks) is what keeps the brain from approving its own app. The PWA's approval
  ([ADR 0008](../adr/0008-integrations-plugins-and-secrets.md)) replaces it.
- **The caps on connections' calls live in memory:** a hub restart starts each hour's count
  afresh.
- **An ask holds its app's queue** while it waits (at most 60 s): the app's other runs (a press,
  a firing) wait behind it.
- **Runtime records are trusted at start:** a hand-edited `runtime/<id>.json` can put widgets
  under any id with the app as their owner. The data dir is the user's own.
- A run's wall time includes waiting for its turn on the event loop, so under sustained load a
  well-behaved run can still hit the 5 s limit (a failed scheduled run is retried).

## The API (`AppRuntime`, for the MCP tools)

```ts
const apps = new AppRuntime({ hub, data, clock, log, connections }); // serve() does this with a data dir
apps.start(); // before data.schedules.start()
await apps.validate(manifest); // { ok, errors, warnings, manifest, testRuns }
await apps.testRun(manifest | id, fn, params); // { ok, run, store } on a draft
await apps.keep(manifest); // { ok, id, version, validation, grants, pending } | { ok: false, error, validation }
await apps.edit(id, mergePatch); // the same
await apps.approve(id); // approve every grant it uses; it starts unless paused
await apps.revoke(id); // take back its connections' tools: it waits, its widgets are stale
apps.answer(id, yes, "mail/send_mail"?); // the CLI's answer to its open ask
await apps.call(id, action, params); // { ok, result, logs } | { ok: false, error }
await apps.pause(id);
await apps.resume(id);
await apps.remove(id);
apps.list(); // [{ id, title, description, version, state, paused, builtIn, grants, pending, actions: [{ name, description, inputSchema }], showing, schedules, missed, errors?, lastRun }]
apps.get(id); // manifest, versions, paused, builtIn, approved, pending, store, showing, schedules, runs
apps.runs(id);
```

Errors come back as data (`ok: false` with sentences for a model), never as exceptions.
