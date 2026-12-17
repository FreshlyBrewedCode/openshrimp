import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateWidget, type EntityItem } from "@openshrimp/schema";
import { projectGridId, type AgentsView } from "./agents.ts";
import { FakeBrain } from "./brain/fake.ts";
import { DeviceStore } from "./devices.ts";
import { serve, type Serving } from "./server.ts";
import { deviceKey, FakeDevice, hello, waitFor } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// A hub with data from before starts (#210 broke this: `openshrimp serve` exited at once with
// "Cannot access 'brains' before initialization" on a hub whose data dir held an agent with a
// short headline). The whole `serve`, in temp dirs, twice on the same dirs; the fake brain, so
// no model is called. The CLI's own start is in cli-serve.test.ts.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `osh-start-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

/** Both roles over ACP, as a real hub's brain.json says them; a style, so the job reads it. */
const BRAIN = {
  assistant: { acp: { agent: "claude-code", model: "sonnet" } },
  cheap: { acp: { agent: "claude-code", model: "haiku" } },
  agentHeadlineStyle: "Start with a verb.",
};
const LONG = "Can you look into why the login redirect loops on Safari again and again";
const PROMPT = `Please find out why the OTA update stalls at 80 percent. ${"Log line. ".repeat(80)}`;

type Dirs = { config: string; data: string };
const dirs = (): Dirs => {
  const d = { config: temp("config"), data: temp("data") };
  writeFileSync(join(d.config, "brain.json"), JSON.stringify(BRAIN));
  return d;
};

/** `serve` the way the CLI does: the config dir's tokens and devices, a data dir, builtins. */
function start(
  d: Dirs,
  cheap = "Language: English\nShort one",
  view: AgentsView = "each",
): { serving: Serving; lines: string[] } {
  const lines: string[] = [];
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(d.config),
    devices: new DeviceStore(d.config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: d.data,
    agentsView: view,
    makeBrain: (role) => new FakeBrain(() => (role === "cheap" ? [{ text: cheap }] : [])),
  });
  return { serving, lines };
}

async function report(s: Serving, d: Dirs, id: string, body: Record<string, unknown>) {
  const { token } = new TokenStore(d.config).create(`plugin-${id}`);
  const r = await fetch(`${s.url}/api/agents/${id}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "openshrimp", state: "working", ...body }),
  });
  expect(r.status).toBe(200);
}

const headline = (s: Serving, id: string) =>
  (s.hub.get(`agent-${id}`)?.spec.elements as Record<string, { props: { text?: string } }>)
    ?.headline?.props.text;

/** A first run that leaves the state named: the agents' documents, a device, the apps. */
async function firstRun(d: Dirs, what: "headline-short" | "prompt-short" | "no-short") {
  const { serving } = start(d);
  new FakeDevice(serving.hub).send(hello());
  if (what === "no-short") await report(serving, d, "s1", { headline: "Fix it" });
  if (what === "headline-short") await report(serving, d, "s1", { headline: LONG });
  if (what === "prompt-short")
    await report(serving, d, "s1", { headline: "Fix it", prompt: PROMPT });
  if (what !== "no-short")
    await waitFor(() => headline(serving, "s1") === "Short one", "the short one");
  await serving.stop();
  const doc = JSON.parse(readFileSync(join(d.data, "agents", "agent-s1.json"), "utf8"));
  expect(doc.short).toBe(what === "no-short" ? undefined : "Short one");
}

describe("a hub with data from before starts", () => {
  test("agents with short headlines (from the headline and from the prompt), a paired device, the apps", async () => {
    const d = dirs();
    new DeviceStore(d.config).add("desk", deviceKey().key);
    const { serving } = start(d);
    new FakeDevice(serving.hub).send(hello());
    await report(serving, d, "s1", { headline: LONG });
    await report(serving, d, "s2", { headline: "Fix it", headlineFrom: "title", prompt: PROMPT });
    await report(serving, d, "s3", { headline: "Fix the build" });
    await waitFor(
      () => headline(serving, "s1") === "Short one" && headline(serving, "s2") === "Short one",
      "the short headlines",
    );
    await serving.stop();
    expect(readdirSync(join(d.data, "agents")).sort()).toEqual([
      "agent-s1.json",
      "agent-s2.json",
      "agent-s3.json",
    ]);
    expect(readdirSync(join(d.data, "apps")).length).toBeGreaterThan(0);
    // The second start: everything back, nothing asked of the model.
    const again = start(d, "Language: English\nShould not run");
    cleanups.push(() => again.serving.stop());
    expect(headline(again.serving, "s1")).toBe("Short one");
    expect(headline(again.serving, "s2")).toBe("Short one");
    expect(headline(again.serving, "s3")).toBe("Fix the build");
    expect(new DeviceStore(d.config).list().map((x) => x.name)).toEqual(["desk"]);
    const health = await (await fetch(`${again.serving.url}/health`)).json();
    expect(health).toMatchObject({ brain: { assistant: "stopped", cheap: "stopped" } });
  });

  // Which stored state it was: each alone (on #210's main, only the first threw).
  for (const what of ["headline-short", "prompt-short", "no-short"] as const)
    test(`only an agent: ${what}`, async () => {
      const d = dirs();
      await firstRun(d, what);
      const again = start(d);
      cleanups.push(() => again.serving.stop());
      expect(headline(again.serving, "s1")).toBe(what === "no-short" ? "Fix it" : "Short one");
    });

  test("only a paired device and the apps", async () => {
    const d = dirs();
    new DeviceStore(d.config).add("desk", deviceKey().key);
    await start(d).serving.stop();
    const again = start(d);
    cleanups.push(() => again.serving.stop());
    expect(again.serving.port).toBeGreaterThan(0);
  });
});

/** The project's grid (grid mode: one per project, #307). */
const GRID_ID = projectGridId("openshrimp");
/** The grid's item of an agent (grid mode). */
const item = (s: Serving, id: string) =>
  (
    s.hub.get(GRID_ID)?.spec.elements as
      | Record<string, { props: { items?: EntityItem[] } }>
      | undefined
  )?.agents?.props.items?.find((i) => i.id === id);

describe("a hub with data from before starts in grid mode (#215)", () => {
  test("grid → grid → each → grid on the same data: the short headlines, the ask, no orphans", async () => {
    const d = dirs();
    new DeviceStore(d.config).add("desk", deviceKey().key);
    const { serving } = start(d, undefined, "grid");
    new FakeDevice(serving.hub).send(hello());
    await report(serving, d, "s1", { headline: LONG });
    await report(serving, d, "s2", { headline: "Fix it", headlineFrom: "title", prompt: PROMPT });
    await report(serving, d, "s3", {
      state: "needs-you",
      question: "Push?",
      choices: ["Yes", "No"],
    });
    await waitFor(
      () =>
        item(serving, "s1")?.headline === "Short one" &&
        item(serving, "s2")?.headline === "Short one",
      "the short headlines in the grid",
    );
    expect(serving.hub.ids().sort()).toEqual(["agent-s3", GRID_ID]);
    expect(validateWidget(serving.hub.get(GRID_ID)!.spec).ok).toBe(true);
    await serving.stop();

    // Again in grid mode: the same grid, nothing asked of the model.
    const again = start(d, "Language: English\nShould not run", "grid");
    expect(again.serving.hub.ids().sort()).toEqual(["agent-s3", GRID_ID]);
    expect(item(again.serving, "s1")?.headline).toBe("Short one");
    expect(item(again.serving, "s3")?.status).toBe("needs-you");
    await again.serving.stop();

    // Switched to one widget per agent: no grid left over.
    const each = start(d, "Language: English\nShould not run");
    expect(each.serving.hub.ids().sort()).toEqual(["agent-s1", "agent-s2", "agent-s3"]);
    expect(headline(each.serving, "s2")).toBe("Short one");
    await each.serving.stop();

    // And back: no widget per agent left over but the ask.
    const grid = start(d, "Language: English\nShould not run", "grid");
    cleanups.push(() => grid.serving.stop());
    expect(grid.serving.hub.ids().sort()).toEqual(["agent-s3", GRID_ID]);
    const health = await (await fetch(`${grid.serving.url}/health`)).json();
    expect(health).toMatchObject({ brain: { assistant: "stopped", cheap: "stopped" } });
  });
});

describe("serve's construction order", () => {
  /**
   * A closure in `serve` that reads a `const` or `let` declared further down throws if anything
   * calls it before that line ran (the temporal dead zone: #210's "Cannot access 'brains' before
   * initialization"). Each such use is listed here, reviewed: it runs only after `serve` returned
   * (a device's input, a pairing, a request). A new one fails this test until it is moved or
   * reviewed and added.
   */
  const REVIEWED: Record<string, string[]> = {
    // hub.onTalkInput's handler: a device's talk input, only once devices connect.
    voice: ["voice.dropAll"],
    // Pairing's onFirmwareKey: a shrimp pairing, only once the hub listens. The owner's progress:
    // a phone's `updates` topic, only once a phone connected.
    updates: ["updates.trust", "updates.progress"],
    // The owner's and the connections' sign-in redirect, and request handlers: after listening.
    port: ["${port}"],
  };

  test("no closure reads a binding declared later, except the reviewed ones", () => {
    const lines = readFileSync(join(import.meta.dir, "server.ts"), "utf8").split("\n");
    const start = lines.findIndex((l) => l.startsWith("export function serve("));
    const end = lines.findIndex((l, i) => i > start && l === "}");
    const declared = new Map<string, number>();
    for (let i = start; i < end; i++) {
      const m = /^ {2}(?:const|let) (\w+)/.exec(lines[i]!);
      if (m) declared.set(m[1]!, i);
    }
    const early: string[] = [];
    for (const [name, at] of declared)
      for (let i = start; i < at; i++) {
        // Without comments and plain string literals (words in sentences are not uses).
        const line = lines[i]!.trim().replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
        if (line.startsWith("//") || line.startsWith("*")) continue;
        // A use, not a word in a sentence or a property: `name.x`, `name(`, `${name}`, `name)`.
        const use = new RegExp(`(?<![\\w.?])${name}(?=[.(),;\\]}]|\\?\\.)`);
        if (use.test(line)) early.push(`${name}: ${line}`);
      }
    for (const e of early) {
      const name = e.split(":")[0]!;
      expect([e, (REVIEWED[name] ?? []).some((r) => e.includes(r))]).toEqual([e, true]);
    }
  });
});
