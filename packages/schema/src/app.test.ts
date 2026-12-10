import { describe, expect, test } from "bun:test";
import {
  checkManifest,
  checkParams,
  mcpGrant,
  paramsJsonSchema,
  usedMcp,
  usedTools,
  type ParamSpec,
} from "./app.ts";

const notice = {
  schemaVersion: 2,
  root: "widget",
  elements: {
    widget: { type: "Widget", props: { status: "notice" }, children: ["value", "label"] },
    value: { type: "Value", props: { text: { $state: "/count" } } },
    label: { type: "Label", props: { text: "Count" } },
  },
};
const ask = {
  schemaVersion: 2,
  root: "widget",
  elements: {
    widget: { type: "Widget", props: { status: "needs-you" }, children: ["text", "choice"] },
    text: { type: "Headline", props: { text: { $state: "/text" } } },
    choice: {
      type: "Choice",
      props: {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      },
    },
  },
};

const app = (extra: Record<string, unknown> = {}) => ({
  manifestVersion: 1,
  id: "counter",
  title: "Counter",
  description: "Counts.",
  state: { count: 0 },
  widgets: { count: notice, ask },
  functions: {
    bump: {
      code: `const n = (await tools.store.get("/count")) + 1;\nawait tools.store.set("/count", n);\nawait tools.screen.show("count", { state: { count: n } });`,
    },
    answer: { code: `return params.answer;` },
  },
  actions: {
    set: {
      description: "Set the count.",
      params: { to: { type: "integer", min: 0 } },
      sample: { to: 3 },
      code: `await tools.store.set("/count", params.to);`,
    },
  },
  triggers: [{ every: "5m", run: "bump" }],
  on: { "ask.choose": "answer", "count.dismiss": "bump" },
  ...extra,
});

const errors = (input: unknown) =>
  checkManifest(input)
    .issues.filter((i) => i.severity === "error")
    .map((i) => `${i.path}: ${i.message}`);
const warnings = (input: unknown) =>
  checkManifest(input)
    .issues.filter((i) => i.severity === "warning")
    .map((i) => `${i.path}: ${i.message}`);

describe("checkManifest", () => {
  test("a good manifest passes, with grants derived from the code", () => {
    const r = checkManifest(app());
    expect(errors(app())).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.manifest?.grants).toEqual(["screen", "store"]);
    expect(warnings(app())).toEqual([]);
  });

  test("grants written by hand are replaced by the derived ones, with a warning", () => {
    const r = checkManifest(app({ grants: ["schedule"] }));
    expect(r.manifest?.grants).toEqual(["screen", "store"]);
    expect(warnings(app({ grants: ["schedule"] }))).toEqual([
      "/grants: grants are derived from the code: screen, store (the manifest said schedule).",
    ]);
  });

  test("shape errors name the field", () => {
    expect(errors({ ...app(), id: "My App", extra: 1 })).toEqual([
      "/id: id is lower-case letters, digits and dashes, starting with a letter (≤ 32).",
      '/: the manifest has unknown field "extra".',
    ]);
    expect(errors({ ...app(), manifestVersion: 2 })).toEqual([
      "/manifestVersion: manifestVersion must be one of 1.",
    ]);
    expect(errors({ ...app(), description: undefined })).toEqual([
      "/description: description must be a string (it is missing).",
    ]);
    expect(errors("nope")[0]).toContain("An app manifest is a JSON object");
  });

  test("templates are checked with the widget rules, under /widgets/<name>", () => {
    const bad = structuredClone(notice) as typeof notice;
    (bad.elements.label.props as { text: string }).text = "x".repeat(40);
    expect(errors(app({ widgets: { count: bad, ask } }))).toEqual([
      '/widgets/count/elements/label/props/text: Template "count": "label" (Label): text is 40 characters; the limit is 24. A Label is one name (a project, a room, an app); the OS cuts it if it must.',
    ]);
  });

  test("wiring: functions, templates, events", () => {
    const r = errors(
      app({
        on: {
          "ask.choose": "nope",
          "count.choose": "bump",
          "ask.dismiss": "bump",
          "gone.toggle": "bump",
          "ask.press": "bump",
          weird: "bump",
        },
        triggers: [
          { at: "08:00", every: "5m", run: "missing" },
          { every: "1h", repeat: "daily", run: "bump" },
        ],
        loads: [{ run: "bump", every: "1m", into: "/a/b" }],
      }),
    );
    expect(r).toEqual([
      '/on/ask.choose: on "ask.choose" runs "nope", which is not a function or action of this app (it has "bump", "answer", "set").',
      '/on/count.choose: on "count.choose": template "count" has no Choice or PhoneOption.',
      '/on/ask.dismiss: on "ask.dismiss": only a notice can be dismissed on the device; template "ask" is not status "notice".',
      '/on/gone.toggle: on "gone.toggle": there is no template "gone" (the app has "count", "ask").',
      '/on/ask.press: "press" is not a device event; use choose, toggle, dismiss.',
      '/on/weird: on keys are "<template>.<event>" (e.g. "due.choose"), not "weird".',
      '/triggers/0: triggers[0] runs "missing", which is not a function or action of this app (it has "bump", "answer", "set").',
      "/triggers/0: triggers[0] needs exactly one of at and every.",
      '/triggers/1: triggers[1]: repeat goes with a wall-clock at like "19:00".',
      "/loads/0/into: loads[0].into is /a/b, but the store's initial state has no /a; add it to state.",
    ]);
  });

  test("a Choice nobody answers is a warning", () => {
    const { on: _, ...rest } = app();
    expect(warnings(rest)).toEqual([
      '/widgets/ask: Template "ask" has a Choice but no on "ask.choose": answers to it are ignored.',
    ]);
  });

  test("names: a function and an action may not share one", () => {
    const a = app();
    expect(errors({ ...a, functions: { ...a.functions, set: { code: "return 1;" } } })).toEqual([
      '/actions/set: "set" is both a function and an action; functions and actions share one set of names.',
    ]);
  });

  test("actions need a sample when they take params, and it must fit", () => {
    const a = app();
    const { sample: _, ...noSample } = a.actions.set;
    expect(errors({ ...a, actions: { set: noSample } })).toEqual([
      '/actions/set: actions.set needs a "sample": params for its test run when the app is saved, e.g. { "to": 1 }.',
    ]);
    expect(errors({ ...a, actions: { set: { ...a.actions.set, sample: { to: -1 } } } })).toEqual([
      "/actions/set/sample: actions.set.sample: to is -1; the minimum is 0.",
    ]);
  });

  test("tools: unknown namespaces and tools[…] are errors", () => {
    const a = app();
    expect(
      errors({
        ...a,
        functions: {
          ...a.functions,
          f: { code: `await tools.http.get("x");` },
          g: { code: `const t = "store"; await tools[t].get("/");` },
        },
      }),
    ).toEqual([
      "/functions/f/code: functions.f uses tools.http, which does not exist; a function has tools.screen, tools.store, tools.schedule, tools.mcp, tools.call.",
      "/functions/g/code: functions.g uses tools[…]; call tools by name (tools.store.get(…)) so the hub can see which tools the app uses.",
    ]);
    expect(usedTools(`await tools.call("x"); tools . store.get(); tools?.screen.show()`)).toEqual({
      names: ["call", "screen", "store"],
      dynamic: false,
    });
  });

  test("tools.mcp: each connection and tool named in plain strings is a grant of its own (#139)", () => {
    const a = app();
    const m = {
      ...a,
      functions: {
        ...a.functions,
        poll: {
          code: `const r = await tools.mcp.call("mail", "list_unread", { max: 5 });\nconst s = await tools?.mcp?.call('mail', 'search_mail', { query: "x" });\nawait tools.mcp.call("mail", "list_unread", {});\nreturn r.data;`,
        },
      },
      mcpSamples: { "mail/list_unread": { data: [] }, "mail/search_mail": { text: "[]" } },
    };
    const r = checkManifest(m);
    expect(errors(m)).toEqual([]);
    expect(warnings(m)).toEqual([]);
    expect(r.manifest?.grants).toEqual([
      "screen",
      "store",
      "mcp:mail/list_unread",
      "mcp:mail/search_mail",
    ]);
    expect(mcpGrant("mcp:mail/list_unread")).toEqual({ connection: "mail", tool: "list_unread" });
    expect(mcpGrant("store")).toBeNull();
  });

  test("tools.mcp: a name the hub cannot read from the code is an error; a sample no call uses, a warning", () => {
    const a = app();
    const bad = {
      ...a,
      functions: {
        ...a.functions,
        f: { code: `const c = "mail";\nawait tools.mcp.call(c, "list_unread", {});` },
        g: { code: `const m = tools.mcp;\nawait m.call("mail", "list_unread", {});` },
        h: { code: 'await tools.mcp.call(`mail`, "x", {});' },
        i: { code: `await tools.mcp.call("Mail!", "x", {});` },
      },
      mcpSamples: { "mail/list_unread": { data: 1 }, nope: { data: 1 } },
    };
    const fix =
      'uses tools.mcp without naming the connection and the tool as plain strings; write tools.mcp.call("mail", "list_unread", { … }) (lower-case connection name, the tool\'s own name) so the hub can see what the app reaches.';
    expect(errors(bad)).toEqual([
      `/functions/f/code: functions.f ${fix}`,
      `/functions/g/code: functions.g ${fix}`,
      `/functions/h/code: functions.h ${fix}`,
      `/functions/i/code: functions.i ${fix}`,
      '/mcpSamples/nope: mcpSamples keys are "<connection>/<tool>", like "mail/list_unread", not "nope".',
    ]);
    const unused = { ...a, mcpSamples: { "mail/list_unread": { data: 1 } } };
    expect(warnings(unused)).toEqual([
      '/mcpSamples/mail~1list_unread: mcpSamples has "mail/list_unread", which no function calls (tools.mcp.call("mail", "list_unread", …)).',
    ]);
    expect(usedMcp(`tools.mcp.call("a", "b"); tools.mcp.call(x, "b")`)).toEqual({
      grants: ["mcp:a/b"],
      unreadable: 1,
    });
    // A hand-written mcp grant the code does not use is replaced, with the warning as before.
    const hand = { ...a, grants: ["screen", "store", "mcp:mail/send_mail"] };
    expect(checkManifest(hand).manifest?.grants).toEqual(["screen", "store"]);
  });

  test("names Object.prototype has are not templates, state paths or params", () => {
    // These found Object's own properties: the first threw instead of answering.
    expect(
      errors(app({ on: { "constructor.choose": "answer", "toString.dismiss": "bump" } })),
    ).toEqual([
      '/on/constructor.choose: on "constructor.choose": there is no template "constructor" (the app has "count", "ask").',
      '/on/toString.dismiss: on "toString.dismiss": there is no template "toString" (the app has "count", "ask").',
    ]);
    expect(errors(app({ loads: [{ run: "bump", every: "5m", into: "/toString/x" }] }))).toEqual([
      "/loads/0/into: loads[0].into is /toString/x, but the store's initial state has no /toString; add it to state.",
    ]);
    expect(checkParams({ to: { type: "integer" } }, { to: 1, constructor: 2 })).toEqual([
      'unknown param "constructor"; the params are "to".',
    ]);
  });

  test("arrangement is kept, with a warning that it does nothing yet", () => {
    expect(warnings(app({ arrangement: "list" }))).toEqual([
      "/arrangement: arrangement is kept but not applied yet: the app's widgets join the screen one by one.",
    ]);
  });
});

describe("action params", () => {
  const specs: Record<string, ParamSpec> = {
    text: { type: "string", maxLength: 5 },
    n: { type: "integer", min: 1, max: 3, optional: true },
    kind: { type: "string", enum: ["a", "b"], optional: true },
    tags: { type: "array", items: { type: "string" }, maxLength: 2, optional: true },
  };

  test("checkParams says what is wrong", () => {
    expect(checkParams(specs, { text: "hello" })).toEqual([]);
    expect(
      checkParams(specs, { text: "too long", n: 1.5, kind: "c", tags: ["x", 1], extra: 1 }),
    ).toEqual([
      'unknown param "extra"; the params are "text", "n", "kind", "tags".',
      "text is 8 characters long; the limit is 5.",
      "n is 1.5; it must be an integer.",
      'kind is "c"; use one of "a", "b".',
      "tags [1] is 1; it must be a string.",
    ]);
    expect(checkParams(specs, {})).toEqual(["text is missing (string)."]);
    expect(checkParams(specs, [])).toEqual(["params must be an object."]);
  });

  test("paramsJsonSchema is an MCP tool's inputSchema", () => {
    expect(paramsJsonSchema(specs)).toEqual({
      type: "object",
      properties: {
        text: { type: "string", maxLength: 5 },
        n: { type: "integer", minimum: 1, maximum: 3 },
        kind: { type: "string", enum: ["a", "b"] },
        tags: { type: "array", items: { type: "string" }, maxItems: 2 },
      },
      required: ["text"],
      additionalProperties: false,
    });
  });
});

describe("the pomodoro's tries (#96)", () => {
  const focus = {
    schemaVersion: 2,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { status: "working", kind: "timer" },
        children: ["left", "name", "bar"],
      },
      left: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
      name: { type: "Label", props: { text: "Focus" } },
      bar: {
        type: "Bar",
        props: {
          value: { $progress: { $state: "/start" }, to: { $state: "/end" }, remaining: true },
        },
      },
    },
  };
  const pomodoro = (widgets: Record<string, unknown>) => ({
    manifestVersion: 1,
    id: "pomodoro",
    title: "Pomodoro",
    description: "Focus, then a break.",
    widgets,
    functions: { noop: { code: "return 1;" } },
  });

  test("a countdown to a run-time end in a template is fine", () => {
    const r = checkManifest(pomodoro({ focus }));
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
  });

  test("a camelCase template name says the name to write", () => {
    const r = checkManifest(pomodoro({ breakAsk: focus }));
    expect(r.ok).toBe(false);
    expect(r.issues[0]!.message).toContain('write "break-ask"');
  });
});
