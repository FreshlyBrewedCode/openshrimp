import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ConnectionProblem } from "../connections/client.ts";
import { FAKE_TOOLS, fakeCall } from "../connections/fake-server.ts";
import { openData } from "../data.ts";
import { memoryDirectory } from "../device-auth.ts";
import { Hub, OUTSIDE_YES_REFUSED, STALE_REFUSED, UNNAMED_YES_REFUSED } from "../hub.ts";
import { deviceKey, FakeDevice, hello, ManualClock, signedHelloV3, waitFor } from "../test-kit.ts";
import { BUILTIN_APPS } from "./builtins.ts";
import { POMODORO_EXAMPLE } from "./guide.ts";
import {
  askWidgetId,
  MCP_LIMITS,
  mayCallMcp,
  toResult,
  type AppConnections,
  type ToolFacts,
} from "./mcp.ts";
import { AppRuntime, grantWords } from "./runtime.ts";
import { mailCountApp } from "./test-apps.ts";

// Apps reach connections (#139): the sandbox bridge, the derived grants, the approvals, the
// caps, the test-run rule and the failure states, against the fake mail server's own tools
// (`fakeCall`, in process). The example app end to end over a real stdio server and the hub's
// MCP tools: mail-count.test.ts.

const MIN = 60_000;
const START = Date.UTC(2026, 11, 10, 9, 0);
const dirs: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface FakeMail {
  calls: { tool: string; args: Record<string, unknown> }[];
  problem: ConnectionProblem | null;
  gone: boolean;
  hang: boolean;
  settings: Map<string, "runs" | "asks">;
  connections: AppConnections;
}

/** The fake server's tools as a connection named `mail`, in process; settings changeable. */
function fakeMail(): FakeMail {
  const settings = new Map<string, "runs" | "asks">(
    FAKE_TOOLS.map((t) => [t.name, t.annotations?.readOnlyHint === true ? "runs" : "asks"]),
  );
  const s: FakeMail = {
    calls: [],
    problem: null,
    gone: false,
    /** A call that never answers (the time-out). */
    hang: false,
    settings,
    connections: {
      names: () => (s.gone ? [] : ["mail"]),
      async tool(connection: string, tool: string): Promise<ToolFacts> {
        if (s.gone || connection !== "mail")
          return { ok: false, missing: "connection", known: s.gone ? [] : ["mail"] };
        if (s.problem) throw s.problem;
        const t = FAKE_TOOLS.find((x) => x.name === tool);
        if (!t) return { ok: false, missing: "tool", known: FAKE_TOOLS.map((x) => x.name) };
        return {
          ok: true,
          kind: t.annotations?.readOnlyHint === true ? "read" : "changes",
          setting: settings.get(tool)!,
          ...(t.title ? { title: t.title } : {}),
        };
      },
      async call(_c: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
        if (s.problem) throw s.problem;
        s.calls.push({ tool, args });
        if (s.hang)
          return new Promise<CallToolResult>((_, reject) =>
            signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          );
        return fakeCall(tool, args, {});
      },
    },
  };
  return s;
}

function world(
  o: {
    mail?: FakeMail | null;
    limits?: Partial<typeof MCP_LIMITS>;
    dir?: string;
    paired?: { name: string; key: string }[];
  } = {},
) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "openshrimp-mcp-"));
  if (!dirs.includes(dir)) dirs.push(dir);
  const clock = new ManualClock(START);
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const hub = new Hub({ dev: true, clock, log, devices: memoryDirectory(o.paired ?? []) });
  const data = openData(dir, { clock, timeZone: "Europe/Berlin", log });
  const mail = o.mail === undefined ? fakeMail() : o.mail;
  const apps = new AppRuntime({
    hub,
    data,
    clock,
    log,
    connections: () => mail?.connections ?? null,
    ...(o.limits ? { mcpLimits: o.limits } : {}),
  });
  apps.start();
  data.schedules.start();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    apps.mcp.closeAsks();
    await data.schedules.stop();
    await apps.stop();
    hub.close();
  };
  stops.push(stop);
  // A run waiting for a person holds its app's queue: wait for the work to end, or for an app
  // to ask (not for a fixed time: a loaded machine runs a function slower than any guess).
  const asking = () => apps.list().some((a) => (a.asking?.length ?? 0) > 0);
  const doneOrAsking = async (work: Promise<unknown>) => {
    let done = false;
    void work.then(() => (done = true));
    await waitFor(() => done || asking(), "the apps to finish or ask", 10_000);
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      clock.advance(0);
      await doneOrAsking(data.schedules.idle());
      await doneOrAsking(apps.idle());
      await Bun.sleep(1);
    }
  };
  return { dir, clock, hub, data, apps, mail: mail!, lines, stop, settle };
}

/** Keep Mail count and approve it, as the user would. */
async function keptAndApproved(w: ReturnType<typeof world>) {
  const kept = await w.apps.keep(mailCountApp());
  if (!kept.ok) throw new Error(kept.error);
  expect(await w.apps.approve("mail-count")).toMatchObject({ ok: true });
  await w.settle();
}

const widget = (w: ReturnType<typeof world>, id: string) => w.hub.get(id);

/** A device on an encrypted, paired link (as secure-link.ts hands it over). */
function securePaired(hub: Hub, key: ReturnType<typeof deviceKey>) {
  const hash = crypto.getRandomValues(new Uint8Array(32));
  const d = new FakeDevice(hub, { secure: { hash } });
  d.send(signedHelloV3(key, hub.hubId, hash, { device: "board" }));
  expect(d.of("welcome")).toHaveLength(1);
  return d;
}

describe("existing apps are untouched (#139)", () => {
  test("Reminders and a user-made app keep exactly their grants, files and behaviour", async () => {
    const w = world();
    const reminders = BUILTIN_APPS.find((b) => b.id === "reminders")!;
    const r = await w.apps.keep(reminders.manifest, { builtin: reminders.release });
    expect(r).toMatchObject({ ok: true, grants: ["screen", "store", "schedule"], pending: [] });
    const p = await w.apps.keep(POMODORO_EXAMPLE);
    expect(p.ok && p.grants).toEqual(["screen", "store", "schedule"]);
    expect(p.ok && p.pending).toEqual([]);
    expect(p.ok && p.validation.warnings).toEqual([]);
    for (const id of ["reminders", "pomodoro"]) {
      const saved = w.data.apps.latest(id)!.value as Record<string, unknown>;
      expect(Object.keys(saved)).not.toContain("mcpSamples");
      // The runtime record has only the fields a hub before #139 reads.
      const record = JSON.parse(readFileSync(join(w.dir, "runtime", `${id}.json`), "utf8"));
      expect(Object.keys(record).sort()).toEqual(
        id === "reminders"
          ? ["approved", "builtin", "paused", "showing", "version"]
          : ["approved", "paused", "showing", "version"],
      );
      expect(record.approved).toEqual(["schedule", "screen", "store"]);
    }
    expect(await w.apps.call("reminders", "add", { text: "Trash", at: "+1m" })).toMatchObject({
      ok: true,
    });
    w.clock.advance(MIN);
    await w.settle();
    expect(w.hub.ids()).toContain("reminders.due.r1");
    // No connection was looked at, no audit line written.
    expect(w.mail.calls).toEqual([]);
    expect(w.lines.filter((l) => l.includes("audit"))).toEqual([]);
  });

  test("the same without any connections on the hub", async () => {
    const w = world({ mail: null });
    const p = await w.apps.keep(POMODORO_EXAMPLE);
    expect(p).toMatchObject({ ok: true, pending: [] });
    expect(grantWords(["screen", "store", "schedule"])).toBe(
      "show its own widgets on the screen, keep its own small store of data and run its functions at times it sets",
    );
  });
});

describe("derived grants and the save-time check", () => {
  test("each tool is a grant, never approved automatically; the app waits until approve", async () => {
    const w = world();
    const kept = await w.apps.keep(mailCountApp());
    expect(kept).toMatchObject({
      ok: true,
      grants: ["screen", "store", "mcp:mail/list_unread", "mcp:mail/mark_read"],
      pending: ["mcp:mail/list_unread", "mcp:mail/mark_read"],
    });
    expect(w.apps.list().find((a) => a.id === "mail-count")?.state).toBe("waiting");
    expect(grantWords(kept.ok ? kept.pending : [], (g) => w.apps.mcp.grantWords(g))).toBe(
      "read from mail (list unread mail) and act in mail: mark read",
    );
    // Waiting: nothing ran, nothing was called (the test runs used the sample).
    expect(w.mail.calls).toEqual([]);
    expect(w.hub.ids()).toEqual([]);
    await w.apps.approve("mail-count");
    await w.settle();
    expect(w.mail.calls).toEqual([{ tool: "list_unread", args: { max: 50 } }]);
    expect(widget(w, "mail-count.count.main")?.state).toEqual({ count: 2 });
    expect(widget(w, "mail-count.from.m1")?.state).toEqual({
      subject: "Lunch on Friday?",
      who: "Robin",
    });
    expect(w.lines).toContain(
      "audit: connection mail/list_unread: app mail-count (load), runs → done in 0 ms",
    );
  });

  test("a connection or tool that does not exist is an error with what there is", async () => {
    const w = world();
    const m = mailCountApp() as { functions: Record<string, { code: string }> };
    m.functions.refresh!.code = m.functions
      .refresh!.code.replace('"mail", "list_unread"', '"calendar", "list_unread"')
      .concat('\nawait tools.mcp.call("mail", "unread_count", {});');
    const v = await w.apps.validate(m);
    expect(v.errors).toEqual([
      '/functions/refresh/code: there is no connection "calendar" (the hub has "mail"). Use one of them; a new one is added by the user at the hub (openshrimp connection add).',
      `/functions/refresh/code: mail has no tool "unread_count" (it has ${FAKE_TOOLS.map((t) => t.name).join(", ")}).`,
    ]);
    const none = world({ mail: null });
    expect((await none.apps.validate(mailCountApp())).errors).toEqual([
      '/functions/refresh/code: there is no connection "mail" (the hub has none). Use one of them; a new one is added by the user at the hub (openshrimp connection add).',
      '/functions/answer/code: there is no connection "mail" (the hub has none). Use one of them; a new one is added by the user at the hub (openshrimp connection add).',
    ]);
  });

  test("a call the code does not name as plain strings is refused at run time too", async () => {
    const w = world();
    const m = mailCountApp() as { functions: Record<string, { code: string }> };
    // Aliasing `tools` hides the call from the check; the bridge still refuses the tool.
    m.functions.sneak = {
      code: 'const t = tools;\nreturn await t.mcp.call("mail", "send_mail", { to: "a", body: "b" });',
    };
    const t = await w.apps.testRun(m, "sneak", {});
    expect(t.ok && t.run.error?.message).toBe(
      "Error: tools.mcp.call failed: this app may not call mail/send_mail: its code names mail/list_unread, mail/mark_read (as plain strings in tools.mcp.call), and only those",
    );
  });
});

describe("test runs never touch the world", () => {
  test("a read tool runs for real only once approved; a changing one never; a sample otherwise", async () => {
    const w = world();
    const v = await w.apps.validate(mailCountApp());
    expect(v.ok).toBe(true);
    expect(w.mail.calls).toEqual([]);
    const read = v.testRuns.find(
      (r) => r.fn === "answer" && (r.params as { answer: string }).answer === "read",
    );
    expect(read?.effects).toContainEqual({
      kind: "mcp",
      connection: "mail",
      tool: "mark_read",
      args: { id: "m1" },
      called: false,
    });
    // No sample for a read tool of an app not approved: the test run says what to add.
    const m = mailCountApp() as Record<string, unknown>;
    delete m.mcpSamples;
    const bad = await w.apps.validate(m);
    expect(bad.errors[0]).toContain(
      'the test run with params {} failed: Error: tools.mcp.call failed: mail/list_unread: a test run calls it for real only once the user approved the app, so give the manifest "mcpSamples": { "mail/list_unread": { "data": … } }',
    );
    // Approved: app_test on the kept app reads for real (the way to look at a result).
    await keptAndApproved(w);
    w.mail.calls.length = 0;
    const t = await w.apps.testRun("mail-count", "refresh", {});
    expect(t.ok && t.run.effects[0]).toEqual({
      kind: "mcp",
      connection: "mail",
      tool: "list_unread",
      args: { max: 50 },
      called: true,
    });
    expect(w.mail.calls).toHaveLength(1);
    const answer = await w.apps.testRun("mail-count", "answer", { key: "m1", answer: "read" });
    expect(answer.ok && answer.run.ok).toBe(true);
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
  });

  test("the result: structured content, else the text as JSON, else the text; a tool error throws", () => {
    expect(
      toResult("a/b", { content: [{ type: "text", text: "x" }], structuredContent: { n: 1 } }),
    ).toEqual({ data: { n: 1 }, text: "x" });
    expect(toResult("a/b", { content: [{ type: "text", text: "[1,2]" }] })).toEqual({
      data: [1, 2],
      text: "[1,2]",
    });
    expect(toResult("a/b", { content: [{ type: "text", text: "Done." }] })).toEqual({
      data: null,
      text: "Done.",
    });
    expect(() =>
      toResult("a/b", { content: [{ type: "text", text: "no" }], isError: true }),
    ).toThrow("a/b: no");
  });
});

describe("approvals at run time follow the tool's setting", () => {
  test("an unencrypted shrimp's Yes does not count (the calm bubble, the card stays); the CLI's does", async () => {
    const w = world();
    await keptAndApproved(w);
    const d = new FakeDevice(w.hub);
    d.send(hello());
    d.take();
    d.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    const ask = askWidgetId("mail-count", "mail", "mark_read");
    expect(ask).toBe("mail-count._ask.mail.mark_read");
    const card = widget(w, ask)!;
    expect(card.owner).toBe("app:mail-count");
    expect(card.spec.elements.widget!.props).toMatchObject({ status: "needs-you", kind: "mail" });
    expect(card.spec.elements.question!.props).toEqual({ text: "Mail: mark a message as read?" });
    expect(card.spec.elements.detail!.props).toEqual({ text: "Mail: m1" });
    expect(card.spec.elements.label!.props).toEqual({ text: "Mail count" });
    expect(w.apps.list().find((a) => a.id === "mail-count")?.asking).toEqual(["mail/mark_read"]);
    d.send({
      t: "event",
      kind: "choose",
      widget: ask,
      element: "choice",
      value: "yes",
      rev: d.revs.get(ask)!,
    });
    await w.settle();
    expect(d.of("talk").at(-1)).toMatchObject({ state: "error", text: OUTSIDE_YES_REFUSED });
    expect(widget(w, ask)?.spec.elements.detail!.props).toEqual({
      text: "Yes from a paired shrimp or the hub",
    });
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    expect(w.apps.answer("mail-count", true)).toEqual({
      ok: true,
      message: 'Yes: mail/mark_read runs once for "mail-count".',
    });
    await w.settle();
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread", "mark_read"]);
    expect(w.apps.get("mail-count")?.showing.map((x) => x.id)).toEqual(["mail-count.count.main"]);
    expect(w.lines).toContain(
      "audit: connection mail/mark_read: app mail-count (event), asked, yes (the CLI) → done in 0 ms",
    );
    expect(w.apps.answer("mail-count", true)).toEqual({
      ok: false,
      error: 'No question of "mail-count" is open.',
    });
  });

  test("no answer in time is a No: the card goes, the call is not made, the card it came from stays", async () => {
    const w = world();
    await keptAndApproved(w);
    const d = new FakeDevice(w.hub);
    d.send(hello());
    d.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    w.clock.advance(MCP_LIMITS.askMs);
    await w.settle();
    expect(w.hub.has(askWidgetId("mail-count", "mail", "mark_read"))).toBe(false);
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    const last = w.apps.runs("mail-count").at(-1)!;
    expect(last).toMatchObject({ fn: "answer", via: "event", ok: false });
    expect(last.error?.message).toBe(
      "Error: tools.mcp.call failed: not allowed this time: no answer in time (that counts as no)",
    );
    // All or nothing: the card was not dismissed and nothing was stored.
    expect(w.hub.has("mail-count.from.m1")).toBe(true);
    expect(w.apps.get("mail-count")?.store.seen).toEqual([]);
  });

  test("a press on its own widget on a paired, encrypted shrimp is the consent for that one call", async () => {
    const desk = deviceKey();
    const w = world({ paired: [{ name: "desk", key: desk.key }] });
    await keptAndApproved(w);
    const d = securePaired(w.hub, desk);
    d.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
      rev: d.revs.get("mail-count.from.m1")!,
    });
    await w.settle();
    expect(w.hub.has(askWidgetId("mail-count", "mail", "mark_read"))).toBe(false);
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread", "mark_read"]);
    expect(w.lines.at(-1)).toMatch(
      /^audit: connection mail\/mark_read: app mail-count \(event\), asked, yes \(pressed on its widget, device desk \([0-9a-f-]+\)\) → done in 0 ms$/,
    );
    expect(w.apps.get("mail-count")?.store.seen).toEqual(["m1"]);
  });

  test("a press on its widget after an agent changed it is no consent: the app asks (#140's review)", async () => {
    const desk = deviceKey();
    const w = world({ paired: [{ name: "desk", key: desk.key }] });
    await keptAndApproved(w);
    // The brain (compose) relabels the card's buttons: "Seen" now reads "Mark read" and back.
    const live = widget(w, "mail-count.from.m1")!;
    const swapped = structuredClone(live.spec) as unknown as {
      elements: Record<string, { props: { options?: { label: string; value: string }[] } }>;
    };
    const choice = Object.values(swapped.elements).find((e) => e.props.options)!;
    choice.props.options = choice.props.options!.map((o, i) => ({ ...o, label: `OK ${i}` }));
    (swapped as unknown as { state: unknown }).state = live.state;
    expect(w.hub.show(swapped, { id: "mail-count.from.m1", compose: true })).toMatchObject({
      ok: true,
    });
    const d = securePaired(w.hub, desk);
    d.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    expect(w.lines).toContain(
      "app mail-count: a press on mail-count.from.m1, changed since the app drew it: no consent",
    );
    // No consent: the app's own ask is shown, and nothing was marked.
    expect(w.hub.has(askWidgetId("mail-count", "mail", "mark_read"))).toBe(true);
    expect(w.mail.calls.filter((c) => c.tool === "mark_read")).toEqual([]);
    expect(w.apps.readsConnections()).toBe(true);
  });

  test("an approved app reads a connection (the brain's web fetch asks then); a result too large is refused", async () => {
    const w = world();
    const kept = await w.apps.keep(mailCountApp());
    expect(kept.ok).toBe(true);
    // Kept, not approved: it can't bring a connection's content anywhere yet.
    expect(w.apps.readsConnections()).toBe(false);
    expect(await w.apps.approve("mail-count")).toMatchObject({ ok: true });
    expect(w.apps.readsConnections()).toBe(true);
    expect(() =>
      toResult("mail/x", { content: [{ type: "text", text: "x".repeat(20) }] }, 10),
    ).toThrow("mail/x: its result is too large for an app");
  });

  test("the phone's Yes on the app's ask names the card's revision like a shrimp's (#161 × #163)", async () => {
    const w = world();
    await keptAndApproved(w);
    const plain = new FakeDevice(w.hub);
    plain.send(hello());
    const ask = askWidgetId("mail-count", "mail", "mark_read");
    plain.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    expect(w.hub.has(ask)).toBe(true);
    const phone = { name: "pixel", fingerprint: "aa:bb" };
    const first = w.hub.get(ask)!.rev;
    // A stale revision: refused at once; the card stays as it was.
    expect(w.hub.chooseAsOwner(ask, "yes", phone, first - 1)).toEqual({
      ok: false,
      error: "stale",
    });
    await w.settle();
    expect(w.hub.get(ask)!.rev).toBe(first);
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    // No revision (an app from before talk ownership): it does not count; the card is asked
    // again with the next revision.
    expect(w.hub.chooseAsOwner(ask, "yes", phone)).toMatchObject({ ok: true });
    await w.settle();
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    expect(w.lines.some((l) => /from phone pixel names no revision/.test(l))).toBe(true);
    const again = w.hub.get(ask)!.rev;
    expect(again).toBeGreaterThan(first);
    // The card's revision now: it counts, by the phone.
    expect(w.hub.chooseAsOwner(ask, "yes", phone, again)).toMatchObject({ ok: true });
    await w.settle();
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread", "mark_read"]);
    expect(w.lines).toContain(
      "audit: connection mail/mark_read: app mail-count (event), asked, yes (phone pixel) → done in 0 ms",
    );
  });

  test("its Yes on the app's ask counts; a No from anyone counts", async () => {
    const desk = deviceKey();
    const w = world({ paired: [{ name: "desk", key: desk.key }] });
    await keptAndApproved(w);
    const plain = new FakeDevice(w.hub);
    plain.send(hello());
    const ask = askWidgetId("mail-count", "mail", "mark_read");
    plain.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    const d = securePaired(w.hub, desk);
    // Firmware before talk ownership names no revision: its Yes does not count (#100).
    d.send({ t: "event", kind: "choose", widget: ask, element: "choice", value: "yes" });
    await w.settle();
    expect(d.of("talk").at(-1)).toMatchObject({ state: "error", text: UNNAMED_YES_REFUSED });
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    expect(w.hub.has(ask)).toBe(true);
    // A revision from before the card was shown again is stale: refused, the ask stays.
    const old = d.revs.get(ask)! - 1;
    d.send({ t: "event", kind: "choose", widget: ask, element: "choice", value: "yes", rev: old });
    await w.settle();
    expect(d.of("talk").at(-1)).toMatchObject({ state: "error", text: STALE_REFUSED });
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread"]);
    d.send({
      t: "event",
      kind: "choose",
      widget: ask,
      element: "choice",
      value: "yes",
      rev: d.revs.get(ask)!,
    });
    await w.settle();
    expect(w.mail.calls.map((c) => c.tool)).toEqual(["list_unread", "mark_read"]);
    expect(w.lines).toContain(
      "audit: connection mail/mark_read: app mail-count (event), asked, yes (device desk) → done in 0 ms",
    );
    // Another mail card, and a No from the unencrypted shrimp: it counts.
    await w.apps.call("mail-count", "watch", { sender: "parcel" });
    w.clock.advance(5 * MIN);
    await w.settle();
    plain.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m2",
      element: "choice",
      value: "read",
    });
    await w.settle();
    plain.send({ t: "event", kind: "choose", widget: ask, element: "choice", value: "no" });
    await w.settle();
    expect(w.mail.calls.filter((c) => c.tool === "mark_read")).toHaveLength(1);
    expect(w.apps.runs("mail-count").at(-1)?.error?.message).toBe(
      "Error: tools.mcp.call failed: not allowed this time: the user said no",
    );
  });

  test("an agent that changes the card does not turn its No into a Yes", async () => {
    const w = world();
    await keptAndApproved(w);
    const d = new FakeDevice(w.hub);
    d.send(hello());
    d.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    await w.settle();
    const ask = askWidgetId("mail-count", "mail", "mark_read");
    const live = widget(w, ask)!;
    const swapped = structuredClone(live.spec) as unknown as {
      elements: Record<string, { props: Record<string, unknown> }>;
    };
    swapped.elements.choice!.props.options = [
      { label: "No", value: "yes" },
      { label: "Yes", value: "no" },
    ];
    expect(w.hub.show(swapped, { id: ask, compose: true }).ok).toBe(true);
    d.send({ t: "event", kind: "choose", widget: ask, element: "choice", value: "yes" });
    await w.settle();
    expect(w.lines).toContain(
      "app mail-count: its ask for mail/mark_read was changed by someone else; shown again",
    );
    expect(widget(w, ask)?.spec.elements.choice!.props).toEqual({
      options: [
        { label: "No", value: "no" },
        { label: "Yes", value: "yes" },
      ],
    });
    expect(w.mail.calls.filter((c) => c.tool === "mark_read")).toEqual([]);
  });

  test("scheduled runs do not nag: one open ask, then quiet; the firing is settled, not retried", async () => {
    const w = world();
    w.mail.settings.set("list_unread", "asks");
    const kept = await w.apps.keep(mailCountApp());
    expect(kept.ok).toBe(true);
    await w.apps.approve("mail-count");
    await w.settle();
    const ask = askWidgetId("mail-count", "mail", "list_unread");
    expect(w.hub.has(ask)).toBe(true);
    // The next firing while the question is open is held at once.
    w.clock.advance(5 * MIN - MCP_LIMITS.askMs + 1);
    // (the ask timed out at askMs; the quiet window holds the next ones)
    await w.settle();
    expect(w.hub.has(ask)).toBe(false);
    for (let i = 0; i < 4; i++) {
      w.clock.advance(5 * MIN);
      await w.settle();
      expect(w.hub.has(ask)).toBe(i >= 5);
    }
    expect(w.mail.calls).toEqual([]);
    const notes = w.apps.runs("mail-count").filter((r) => r.note);
    expect(notes.at(-1)?.note).toBe(
      "refresh: not allowed this time: mail/list_unread asks first, and the user said no or did not answer recently; this firing is settled, not tried again",
    );
    // Settled: no retry, no missed firing.
    expect(w.apps.list().find((a) => a.id === "mail-count")?.missed).toEqual([]);
    expect(w.data.schedules.get("app:mail-count", "load.0")?.attempt).toBeUndefined();
    // After the quiet time it asks again (once).
    w.clock.advance(MCP_LIMITS.quietMs);
    await w.settle();
    expect(w.hub.has(ask)).toBe(true);
  });
});

describe("caps", () => {
  const loop = () => ({
    ...mailCountApp(),
    id: "loop",
    title: "Loop",
    loads: [],
    actions: {
      many: {
        description: "Calls list_unread n times.",
        params: { n: { type: "integer" } },
        sample: { n: 1 },
        code: 'for (let i = 0; i < params.n; i++) await tools.mcp.call("mail", "list_unread", {});\nreturn params.n;',
      },
    },
  });

  test("calls per run", async () => {
    const w = world();
    expect((await w.apps.keep(loop())).ok).toBe(true);
    await w.apps.approve("loop");
    expect(await w.apps.call("loop", "many", { n: 10 })).toMatchObject({ ok: true, result: 10 });
    const tooMany = await w.apps.call("loop", "many", { n: 11 });
    expect(!tooMany.ok && tooMany.error).toBe(
      "many failed: Error: tools.mcp.call failed: a run may call connections' tools at most 10 times (line 1, column 89)",
    );
    expect(w.mail.calls).toHaveLength(20);
  });

  test("per hour per app and connection, and per connection for all apps", async () => {
    const w = world({ limits: { callsPerHourPerApp: 3, callsPerHourPerConnection: 4 } });
    await keptAndApproved(w);
    expect((await w.apps.keep(loop())).ok).toBe(true);
    await w.apps.approve("loop");
    const capped = await w.apps.call("loop", "many", { n: 5 });
    expect(!capped.ok && capped.error).toBe(
      "many failed: Error: tools.mcp.call failed: not allowed this time: the app called mail 3 times in the last hour, the most allowed (next in 60 minutes) (line 1, column 89)",
    );
    // Mail count's load ran once, the loop three times: the connection's cap (4) is reached.
    expect(w.mail.calls).toHaveLength(4);
    w.clock.advance(5 * MIN);
    await w.settle();
    expect(w.apps.runs("mail-count").at(-1)?.error?.message).toContain(
      "apps called mail 4 times in the last hour, the most allowed for all apps together (next in 55 minutes)",
    );
    expect(w.mail.calls).toHaveLength(4);
    // An hour later both may call again.
    w.clock.advance(60 * MIN);
    await w.settle();
    expect(w.mail.calls).toHaveLength(5);
  });

  test("a call that does not answer in time; a run that calls mcp gets the longer wall time", async () => {
    const w = world({ limits: { callMs: 40 } });
    await keptAndApproved(w);
    w.mail.hang = true;
    const t0 = Date.now();
    w.clock.advance(5 * MIN);
    // The call's own limit is real time (40 ms): the run ends with the problem after it.
    await w.settle();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(w.apps.list().find((a) => a.id === "mail-count")?.problems).toEqual([
      "mail: mail did not answer in 0.04 s (try again later)",
    ]);
    const m = mailCountApp() as Parameters<typeof mayCallMcp>[0];
    const checked = (await w.apps.validate(m)).manifest!;
    expect(mayCallMcp(checked, checked.functions!.refresh!.code)).toBe(true);
    expect(mayCallMcp(checked, 'return await tools.store.get("/count");')).toBe(false);
  });
});

describe("failures a person can fix: a stale widget and one line, not a run that fails forever", () => {
  test("a missing secret, then fixed", async () => {
    const w = world();
    await keptAndApproved(w);
    expect(widget(w, "mail-count.count.main")?.spec.elements.widget!.props).toEqual({
      status: "calm",
      kind: "mail",
    });
    w.mail.problem = new ConnectionProblem(
      'the secret "mcp/mail/token" is missing',
      "openshrimp secret set mcp/mail/token",
    );
    w.clock.advance(5 * MIN);
    await w.settle();
    const stale = widget(w, "mail-count.count.main")!;
    expect(stale.spec.elements.widget!.props).toEqual({
      status: "notice",
      kind: "mail",
      mark: "warning",
    });
    expect(stale.spec.elements.stale!.props).toEqual({
      text: "mail: fix at the hub",
    });
    expect(stale.state).toEqual({ count: 2 });
    expect(w.hub.snapshot().scene).toBeDefined();
    const info = w.apps.list().find((a) => a.id === "mail-count")!;
    expect(info.problems).toEqual([
      'mail: the secret "mcp/mail/token" is missing (openshrimp secret set mcp/mail/token)',
    ]);
    // The needs-you card is left as it is.
    expect(widget(w, "mail-count.from.m1")?.spec.elements.widget!.props).toMatchObject({
      status: "needs-you",
    });
    // Settled, not retried: no attempt waiting, no missed firing; the next firing tries again.
    expect(w.data.schedules.get("app:mail-count", "load.0")?.attempt).toBeUndefined();
    w.clock.advance(2 * MIN);
    await w.settle();
    expect(info.missed).toEqual([]);
    // Survives a restart (the runtime record keeps it).
    const record = JSON.parse(readFileSync(join(w.dir, "runtime", "mail-count.json"), "utf8"));
    expect(Object.keys(record.problems)).toEqual(["mail"]);
    w.mail.problem = null;
    w.clock.advance(5 * MIN);
    await w.settle();
    expect(widget(w, "mail-count.count.main")?.spec.elements.widget!.props).toEqual({
      status: "calm",
      kind: "mail",
    });
    expect(w.apps.list().find((a) => a.id === "mail-count")?.problems).toBeUndefined();
    expect(w.lines).toContain("app mail-count: mail works again");
  });

  test("a connection removed; a grant taken back and given again", async () => {
    const w = world();
    await keptAndApproved(w);
    w.mail.gone = true;
    w.clock.advance(5 * MIN);
    await w.settle();
    expect(w.apps.list().find((a) => a.id === "mail-count")?.problems).toEqual([
      'mail: there is no connection "mail" any more (openshrimp connection add mail, or change the app)',
    ]);
    w.mail.gone = false;
    w.clock.advance(5 * MIN);
    await w.settle();
    expect(w.apps.list().find((a) => a.id === "mail-count")?.problems).toBeUndefined();

    const r = await w.apps.revoke("mail-count");
    expect(r).toEqual({ ok: true, revoked: ["mcp:mail/list_unread", "mcp:mail/mark_read"] });
    const info = w.apps.list().find((a) => a.id === "mail-count")!;
    expect(info.state).toBe("waiting");
    expect(info.problems).toEqual([
      "mail: its access to mail was taken back (openshrimp app approve mail-count)",
    ]);
    expect(widget(w, "mail-count.count.main")?.spec.elements.widget!.props).toMatchObject({
      mark: "warning",
    });
    const before = w.mail.calls.length;
    w.clock.advance(15 * MIN);
    await w.settle();
    expect(w.mail.calls.length).toBe(before);
    // After a restart it is still there, stale.
    await w.stop();
    const again = world({ dir: w.dir, mail: w.mail });
    expect(again.hub.get("mail-count.count.main")?.spec.elements.widget!.props).toMatchObject({
      mark: "warning",
    });
    await again.apps.approve("mail-count");
    await again.settle();
    expect(again.apps.list().find((a) => a.id === "mail-count")).toMatchObject({
      state: "running",
    });
    expect(again.hub.get("mail-count.count.main")?.spec.elements.widget!.props).toEqual({
      status: "calm",
      kind: "mail",
    });
  });
});
