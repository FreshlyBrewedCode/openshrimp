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
   its widgets on the real screen as a preview (dismiss them after).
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
  rules), whose { "$state": "/x" } props read the state each show passes. ≤ 12.
- functions: { name: { code, description?, sample? } }. sample: params for the test run.
- actions: functions agents call: { name: { description, params, code, sample } }. params per
  name: { type: string|number|integer|boolean|array|object, description?, optional?, enum?,
  maxLength?, min?, max?, items? }. sample is required when a param is required.
- triggers: [{ run, at: "19:00", repeat?: "daily"|"weekdays" } | { run, every: "2h" }, params?].
- loads: [{ run, every, into: "/path" }]: runs at start and every N; the result goes into the store.
- on: { "<template>.choose|toggle|dismiss": function }: answers on the device. choose passes
  { key, template, answer } (the option's value); toggle { key, template, value }; dismiss
  (notices only) { key, template }.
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
Limits per run: 5 s, 50 ms of CPU, 50 tool calls.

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

## Example: a glass of water every two hours on weekdays
${JSON.stringify(GUIDE_EXAMPLE)}
`;
