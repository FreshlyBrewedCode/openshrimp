/**
 * What `app_guide` returns: how to write an app manifest, for a model, fetched only when it is
 * about to build one (so it costs nothing in sessions that never build an app). The widget design
 * rules are not repeated here: they ride on the `show` tool's description.
 */

/** The example in the guide: a test keeps it valid (mcp-apps.test.ts). */
export const GUIDE_EXAMPLE = {
  manifestVersion: 1,
  id: "water",
  title: "Water",
  description: "A glass of water every two hours on weekdays, 10 to 16; counts the glasses.",
  state: { today: 0, day: "" },
  widgets: {
    drink: {
      schemaVersion: 2,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "needs-you", kind: "app" },
          children: ["value", "choice", "label", "count"],
        },
        value: { type: "Headline", props: { text: "A glass of water" } },
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "Skip", value: "skip" },
              { label: "Drank", value: "drank" },
            ],
          },
        },
        label: { type: "Label", props: { text: "Water" } },
        count: { type: "Detail", props: { text: { $state: "/count" } } },
      },
    },
  },
  actions: {
    status: {
      description: "How many glasses today.",
      code: 'return { today: await tools.store.get("/today") };',
    },
  },
  functions: {
    nudge: {
      code: [
        "const day = new Date(ctx.now).toDateString();",
        'if ((await tools.store.get("/day")) !== day) await tools.store.patch("", { day, today: 0 });',
        'const n = await tools.store.get("/today");',
        'await tools.screen.show("drink", { state: { count: n + " today" } });',
      ].join("\n"),
    },
    answer: {
      code: [
        'await tools.screen.dismiss(params.key, "drink");',
        'if (params.answer === "drank") await tools.store.set("/today", (await tools.store.get("/today")) + 1);',
      ].join("\n"),
    },
  },
  triggers: ["10:00", "12:00", "14:00", "16:00"].map((at) => ({
    at,
    repeat: "weekdays",
    run: "nudge",
  })),
  on: { "drink.choose": "answer" },
};

/**
 * The guide's second example (#96): a pomodoro whose countdown ticks on the device though its end
 * is known only when it starts. Tests keep it valid and run it (mcp-apps.test.ts, runtime.test.ts).
 */
export const POMODORO_EXAMPLE = {
  manifestVersion: 1,
  id: "pomodoro",
  title: "Pomodoro",
  description: "25 minutes of focus, then asks for a 5-minute break, then asks to focus again.",
  state: { next: "" },
  widgets: {
    timer: {
      schemaVersion: 2,
      root: "w",
      elements: {
        w: {
          type: "Widget",
          props: { status: "working", kind: "timer" },
          children: ["left", "name", "bar"],
        },
        left: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
        name: { type: "Label", props: { text: { $state: "/what" } } },
        bar: {
          type: "Bar",
          props: {
            value: { $progress: { $state: "/start" }, to: { $state: "/end" }, remaining: true },
          },
        },
      },
    },
    ask: {
      schemaVersion: 2,
      root: "w",
      elements: {
        w: {
          type: "Widget",
          props: { status: "needs-you", kind: "timer" },
          children: ["q", "choice", "name"],
        },
        q: { type: "Headline", props: { text: { $state: "/q" } } },
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "Stop", value: "stop" },
              { label: "Go", value: "go" },
            ],
          },
        },
        name: { type: "Label", props: { text: "Pomodoro" } },
      },
    },
  },
  actions: {
    start: {
      description: "Start 25 minutes of focus.",
      code: 'return await tools.call("run", { what: "Focus", min: 25 });',
    },
    stop: {
      description: "Stop the pomodoro.",
      code: 'await tools.schedule.cancel("timer");\nawait tools.screen.dismiss("main");',
    },
  },
  functions: {
    run: {
      sample: { what: "Focus", min: 25 },
      code: [
        "const start = new Date(ctx.now).toISOString();",
        "const end = new Date(ctx.now + params.min * 60000).toISOString();",
        'await tools.screen.show("timer", { state: { start, end, what: params.what } });',
        'await tools.schedule.at(end, "done", { what: params.what }, { id: "timer" });',
        "return { end };",
      ].join("\n"),
    },
    done: {
      sample: { what: "Focus" },
      code: [
        'await tools.screen.dismiss("main", "timer");',
        'const focus = params.what === "Focus";',
        'await tools.store.set("/next", focus ? "Break" : "Focus");',
        'await tools.screen.show("ask", { state: { q: focus ? "Time for a break?" : "Back to work?" } });',
      ].join("\n"),
    },
    answer: {
      code: [
        'await tools.screen.dismiss(params.key, "ask");',
        'const what = await tools.store.get("/next");',
        'if (params.answer === "go") await tools.call("run", { what, min: what === "Break" ? 5 : 25 });',
      ].join("\n"),
    },
  },
  on: { "ask.choose": "answer" },
};

export const APP_GUIDE = `# Building an app

An app is something the shrimp keeps doing without you: a manifest (JSON) the hub validates,
keeps and runs on its own clock, on answers from the device and when an agent calls one of its
actions. You write it once; no model runs afterwards.

Before you build: use an existing app's action if one fits (app_list). One app holds many items:
a second reminder is reminders_add, not a new app. Build an app only for something that should
keep going and that no app does yet, and keep it only when the user wants it kept ("keep this",
"always show me ...").

## Steps
1. app_define { manifest }: validates and test-runs everything; nothing is kept. Errors come back
   as "<path>: <what to change>" (code errors with line and column). Fix and define again.
2. app_test { app, function, params, show? }: run one function on a scratch copy; see what it
   returned, logged (console.log), would show and schedule, and the store after. show: true puts
   its widgets on the real screen as a preview (put them away after: put_away).
3. Tell the user what it will do and may do; when they want it, app_keep { id }. Its answer says
   what the app may do: tell the user. Call its actions with app_call right away; in a new
   session they are tools of their own.
4. Later: app_edit { id, patch } (a JSON merge patch on the manifest, null removes a key) makes a
   new version; the store stays. app_pause, app_remove.

## The manifest
- manifestVersion: 1. id: lower-case letters, digits, dashes (stays the same across versions).
  title (≤ 40), description (≤ 200): shown in the apps list.
- state: the store's initial document, one JSON object (≤ 64 KiB). Kept across versions; keys a
  new version adds are added.
- widgets: templates. Each is a widget spec exactly like the show tool's (same elements and
  rules), whose { "$state": "/x" } props read the state each show passes. ≤ 12. Names and
  element keys are lower case with dashes ("break-ask", not "breakAsk").
- functions: { name: { code, description?, sample? } }. sample: params for the test run.
- actions: functions agents call: { name: { description, params, code, sample } }. params per
  name: { type: string|number|integer|boolean|array|object, description?, optional?, enum?,
  maxLength?, min?, max?, items? }. sample is required when a param is required.
- triggers: [{ run, at: "19:00", repeat?: "daily"|"weekdays" } | { run, every: "2h" }, params?].
- loads: [{ run, every, into: "/path" }]: runs at start and every N; the result goes into the store.
- on: { "<template>.choose|toggle|dismiss": function }: answers on the device. choose passes
  { key, template, answer } (the option's value); toggle { key, template, value }; dismiss
  { key, template } (notices only: a living widget sent away goes to the shelf, unheard).
- mcpSamples: { "<connection>/<tool>": { data?, text? } }: what tools.mcp.call returns in a
  test run when the tool is not called for real (below).
- grants are derived from the code; leave them out.

## Functions
code is the body of async function (params, ctx, tools): plain JavaScript, await the tools.
ctx: { now (epoch ms; Date.now() and new Date() return it), timeZone, app, via,
schedule?: { id, due, late, retry } }.
Date's local methods (getHours ...) use the hub's zone. No network, files, timers or fetch.
A run is all or nothing: if it throws, nothing it did happened. Return JSON.
- tools.store.get(path?) / set(path, value) / patch(path, mergePatch): JSON Pointers
  ("/items/0/text"; "/items/-" appends).
- tools.screen.show(template, { key?, state? }): one widget per template and key (default
  "main"); showing the same key again updates it in place. tools.screen.dismiss(key, template?).
  At most 8 widgets per app.
- tools.schedule.at(when, fn, params?, { id?, repeat? }) with when "19:00", "+30m", ISO 8601 or
  epoch ms; once(...) the same without repeat; every("2h", fn, params?, { id? });
  cancel(id); get(id) and list() -> { id, fn, next, ... }. Name a schedule after its item (id)
  so it can be cancelled or replaced.
- tools.call(fn, params?): run another function of the app in the same run.
- tools.mcp.call("<connection>", "<tool>", { arguments }): a tool of the user's connected
  services (below).
Limits per run: 5 s, 50 ms of CPU, 50 tool calls.

## Connected services: tools.mcp
The user's connections (mail, calendar, ...) are reachable as tools.mcp.call("mail",
"list_unread", { max: 50 }); find them with connection_tools (when you have it). Rules:
- Write the connection and the tool as plain strings: each one the code names is a grant the
  user approves (openshrimp app approve <id>); until then the app is kept but does not run. Tell
  the user what it reads or changes.
- It returns { data, text }: data is the tool's structured result (or its text parsed as JSON),
  text its text. Prefer tools that give structured data; check the shape (Array.isArray ...). A
  tool's own error throws "<connection>/<tool>: ...".
- Test runs never touch the world: a read tool runs for real only once the app is approved;
  until then, and for every tool that changes things, the manifest's mcpSamples stands in. Call
  the tool once with connection_call to see a real result and copy its shape into mcpSamples.
  Once kept and approved, app_test { app: "<id>", function } runs read tools for real: put
  console.log(JSON.stringify(r.data)) in the code to look at a result.
- A tool that changes things usually asks the user first (an orange card from the app). So
  scheduled functions and loads should use read tools only; put writes behind a Choice on the
  app's own card: pressing it on the user's paired shrimp is the consent for that call.
- A call happens when it is made, not when the run ends: put it before the store and screen
  changes that depend on it, and keep scheduled functions idempotent.
- When a call is not allowed (a No, a limit, a service that needs the user at the hub) it
  throws; the hub shows the app's widgets as stale and app_list says why. Do not retry in code.
- To show a value right away and keep it current, read it in a load (loads run when the app
  starts, also right after the user approves it); a trigger every 5m first runs after 5 minutes.
- Runs that call tools.mcp get 60 s; each call 30 s; at most 10 calls per run and 60 per hour
  per app and connection (a load every 5 minutes is fine).

## Schedules fire at least once
A scheduled function can run twice for the same firing: after a hub restart in the middle of
its run, or when a failed run is tried again (after 30 s, then 2 min; ctx.schedule.retry is
true). So make it idempotent: a second run with the same params must do nothing new (look up the
item and return if it is gone or already handled; show and schedule with fixed keys and ids, not
new ones). app_define runs each scheduled function twice and warns when the second run changes
something. After three failed tries a firing is missed: app_list shows it, and a one-off waits
until the app is changed (app_edit) or scheduled again. A one-off fires at least 1 s after it was
scheduled, every is at least 10 s, and an app runs at most 60 scheduled functions a minute (more
wait).

## The screen
Few words: a widget is read from arm's length. needs-you (orange) only for what waits for the
user, with a Choice to answer it; notice (white) for news; calm or working otherwise. Dismiss
what no longer matters (a schedule can do it: once("+10m", "clear", ...)).

## Countdowns: the device ticks them
A time value ($countdown, $elapsed, $progress) ticks on the device by itself. When its time is
known only when the app runs (a timer started now), bind the time in the template and pass ISO
times in the show's state; schedule what happens at the end. Never tick a countdown with every().
  left: { "type": "Value", "props": { "text": { "$countdown": { "$state": "/end" } } } }
  bar: { "type": "Bar", "props": { "value": { "$progress": { "$state": "/start" }, "to": { "$state": "/end" } } } }
  const end = new Date(ctx.now + 25 * 60000).toISOString();
  await tools.screen.show("timer", { state: { start: new Date(ctx.now).toISOString(), end } });
  await tools.schedule.at(end, "done", {}, { id: "timer" });
The root's props (status, kind, mark, since) are never bound: write one template per status
("timer" working, "ask" needs-you) and show the one that fits.

## Example: a glass of water every two hours on weekdays
${JSON.stringify(GUIDE_EXAMPLE)}

## Example: a pomodoro (a countdown that starts now)
${JSON.stringify(POMODORO_EXAMPLE)}
`;
