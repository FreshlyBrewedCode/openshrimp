# 0007: Apps on the hub

- Status: accepted (2026-12-07)

## Context

The shrimp is an assistant ([ADR 0006](0006-assistant-and-agent-roles.md)), and most of what an
assistant does should not need custom code from us or anyone else. An agent can already answer a
one-off question with the tools it has (a Gmail MCP, a calendar) and show the answer. What it
cannot do is keep something going once the conversation is over: a reminder that fires at 19:00,
an unread count that stays current, a question whose answer changes something. Building a plugin
for each of these does not scale, and a custom data-binding language would be one more thing for
models to get wrong.

The earlier exploration in
[research/generative-apps-design.md](../research/generative-apps-design.md) describes "generate
once, run forever": the model writes a declarative UI plus small sandboxed functions that call MCP
tools, the host stores and runs them without the model, and the model comes back only to edit or
repair. That is the bridge between one-off answers and plugins.

## Decision

- **Three levels**, from cheapest to most capable:
  1. **One-off:** the assistant answers with its own tools and shows a widget. Nothing is kept.
  2. **App:** something your shrimp keeps doing for you. The assistant writes it once; the hub
     runs it without a model.
  3. **Plugin:** native code on the hub for what an app can't do well
     ([ADR 0008](0008-integrations-plugins-and-secrets.md)).
- **Framing for users:** a **widget** is one card on the screen; anything can show one once. An
  **app** is something your shrimp keeps doing ("Trash reminder", "Unread mail", "Open doors").
  You get one by saying "keep this" or "always show me …". Apps have a list where you can pause
  or remove them and see what each may access.
- **The app manifest** is one stored, versioned JSON document:

  - `manifestVersion`, `id`, `title`, `description`: identity.
  - `widgets`: **widget templates**, widget specs as today (ADR 0002) with live values through
    `$state`. A function shows one with a `key` and its own `state`, so one template can be on
    the screen several times (two reminders due at once are two cards).
  - `state`: the app's **store**, one JSON document, size-capped.
  - `functions`: small programs run in the sandbox; they act only through tools.
  - `actions`: functions with typed parameters that agents can call as tools
    (`reminders.add`).
  - `triggers`: **declarative schedules** (`at`, `every`) that run a function; webhooks later.
  - `loads`: run a function, put the result at a state path, every N.
  - `on`: device events on its widgets (`choose`, `toggle`, `dismiss`) → a function.
  - `arrangement` (optional): how its widgets sit together while the app is opened (below).
  - `grants`: derived from what the functions use; shown for approval when the app is kept.

- **Functions act only through tools:** `screen` (show and dismiss its own widget templates),
  `store` (its own document), `schedule` (`at`, `once`, `cancel`: scheduling is both declared in
  the manifest and a tool, so each item of a list can time itself), `mcp` (the integrations the
  app was granted, through the hub, ADR 0008) and its own actions. No network, no file system,
  no clock beyond `ctx.now`.
- **One app, many items.** A second reminder is a new entry in the Reminders app's store, added
  through its `add` action: no copy of the app, no new code, nothing new to approve. The
  assistant uses an existing app's action before it builds a new app.
- **The sandbox** is a small JavaScript sandbox on the hub (QuickJS class), not AI SDK code mode:
  we have no harness of our own to run code mode in, and the sandbox has to run wherever the
  controller runs (Bun on a laptop or a home server, later the phone). Per run: time, memory and
  tool-call limits.
- **Apps are built through tools** on our MCP server: define, test-run, keep, edit. Any agent with
  the grant can build apps; the shrimp assistant has it by default. Saving validates everything:
  each widget with `validateWidget()`, each function test-run, the wiring between functions,
  state paths and events. Each change is a new version; repair goes through the model, never
  automatically.
- **The OS still owns layout** (principle 2). An app's widgets join the screen one by one under
  the scene policy, like any widget. An app may declare an **arrangement** chosen from a small set
  the OS defines; it applies only while the app is **opened** (full screen, a button leaves),
  never as positions.
- **Reminders is the first built-in app,** written as a manifest like any other, so it proves the
  format.
- **Not now:** several instances of one app with their own settings (revisit when a real use case
  needs it), reactive parameters and client scripts from the research note (a three-button screen
  has no forms or filters), shared multi-user collections.

## Example: the Reminders app (a sketch, not the final format)

```jsonc
{
  "manifestVersion": 1,
  "id": "reminders",
  "title": "Reminders",
  "state": { "items": [] }, // [{ id, text, at, repeat?, done? }]
  "widgets": {
    "due": {/* needs-you: Value {"$state":"/text"}, Choice Later / Done, Label "Reminder" */},
    "done": {/* notice: Result check, Value "Done", Label {"$state":"/text"} */},
  },
  "actions": {
    "add": { "params": { "text": "string ≤ 40", "at": "time", "repeat?": "rule" }, "code": "…" },
    "remove": { "params": { "id": "string" }, "code": "…" },
    "list": { "params": {}, "code": "return tools.store.get('/items')" },
  },
  "functions": {
    "fire": { "code": "tools.screen.show('due', { key: params.id, state: { text: item.text } })" },
    "answer": {
      "code": "done: store + show 'done' for 10 min; later: schedule.once('+30m', 'fire', { id })",
    },
  },
  "on": { "due.choose": "answer" },
  "grants": ["screen", "store", "schedule"],
}
```

"Remind me at 7 to take out the trash" is one call: `reminders.add({ text: "Take out the trash",
at: "19:00" })`. `add` stores the item and calls `schedule.at(at, "fire", { id })`.

> **Amended 2026-12-07 (#39):** the format as built is in [agents/apps.md](../agents/apps.md).
> It refines this sketch without changing a decision: action params are a small JSON Schema
> subset per param (`{ "type": "string", "maxLength": 40 }`) plus a `sample` for the test run at
> save; device events pass `{ key, template, answer | value }`; `schedule` also has `every`;
> `tools.call` runs the app's own functions; `grants` are derived from the code; and a run is all
> or nothing (the store and its screen and schedule calls are applied only when it succeeds).

> **Amended 2026-12-07 (#40):** "agents can call actions as tools" is built as both: running
> apps' actions are MCP tools of their own (`reminders_add`) up to a small budget (token cost),
> and `app_list` / `app_call` reach every action. Grants are approved at keep without asking when
> they are only `screen`, `store` and `schedule` (wave 1); anything else waits for
> `openshrimp app approve`. A built-in app (Reminders) is installed and upgraded by the hub and
> can be paused, not removed or overwritten. Details: [agents/apps.md](../agents/apps.md).

> **Amended 2026-12-07 (#55):** reliability between apps, after a security review. Each app's
> schedules live in a file of their own with their own budget (one app cannot fill another's).
> A scheduled function fires **at least once**, not at most once: the entry is settled only after
> its run succeeds, a run cut short fires again at start, a failed one is retried twice, then
> the firing is missed and shown, never dropped. So scheduled functions must be idempotent;
> validation warns when one is not. One-offs fire at least a second after they are scheduled and
> an app runs at most 60 scheduled functions a minute. An app whose manifest no longer checks at
> start is listed as broken and repaired through the model (`app_edit`), as this ADR says of
> repair; its data is kept. Details: [agents/apps.md](../agents/apps.md).

> **Amended 2026-12-10 (#139, apps reach connections, as built).** The `mcp` tool of the
> decision above is `tools.mcp.call(connection, tool, args)`, bridged out to the hub's MCP
> client ([ADR 0008](0008-integrations-plugins-and-secrets.md)); the credential is added outside
> the sandbox. Details: [agents/apps.md](../agents/apps.md#connections-toolsmcp).
>
> - **A grant per tool,** `mcp:<connection>/<tool>`, derived from the code (both names string
>   literals; anything else is refused at save, and the bridge checks the grant on every call),
>   shown in words at keep ("read from mail (list unread mail)"), never approved automatically
>   (`openshrimp app approve`; `app revoke` takes it back).
> - **At run time the tool's own setting decides:** a tool that asks shows the app's own orange
>   card (No / Yes), answered by the sources that may approve an outside action (the hub's CLI:
>   `openshrimp app answer`; a paired shrimp on an encrypted link); no answer in 60 s is a No. A
>   press on the app's own widget on such a shrimp is the consent for one call. Scheduled runs do
>   not nag: one open ask per app and tool, quiet for 30 minutes after a No, and a held firing is
>   settled rather than retried.
> - **A call is not all or nothing:** it happens when it is made (the run's store, screen and
>   schedules still are).
> - **Caps** (`MCP_LIMITS`): 10 calls a run, 60 an hour per app and connection, 120 an hour per
>   connection for all apps, 30 s a call, 60 s wall time for a run that may call one (the wait
>   for an ask not counted).
> - **Test runs never touch the world:** read tools run for real only when the grant is
>   approved; otherwise the manifest's new `mcpSamples` stands in; tools that change things are
>   never called (recorded as effects).
> - **Failures a person fixes** (a sign-in, a removed connection, access taken back) are the
>   hub's state: the app's calm widgets are drawn stale (the warning badge, "mail: fix at
>   the hub" in the Detail line) and `app_list` has one line, until a call works again.
> - Apps that do not call `tools.mcp` are unchanged: the same grants, files and behaviour.

## Consequences

- Principles 3 and 4 hold: generated code runs only on the hub, and the model writes apps but
  does not run them. Principle 5: an app does only what its grants allow, approved when kept and
  revocable.
- The hub needs **persistence**: apps, their stores and their schedules survive a restart. Today
  all hub state is in memory.
- A **sandbox spike on Bun** comes first: isolation, limits, the cost of a run, the tool bridge.
- Widget ownership (ADR 0006) covers app widgets: an app's widgets belong to the app.
- The research note stays a reference; what this ADR adopts from it: the manifest idea, queries
  and loads, the per-app store, triggers, validation at save, repair through the model.
