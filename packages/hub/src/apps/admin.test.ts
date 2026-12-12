import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appCommand } from "../cli-apps.ts";
import { serve } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import { queuedRequests, readApps, REQUESTS_DIR, waitForResult, writeRequest } from "./admin.ts";
import { countdownApp } from "./test-apps.ts";

// The CLI's side of the apps: reading the data dir, and requests a running hub applies (or the
// next one, at start). Temp dirs and port 0 only.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function dirs() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-admin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { config: join(dir, "config"), data: join(dir, "data") };
}

async function startHub(d: ReturnType<typeof dirs>) {
  const s = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(d.config),
    dataDir: d.data,
    log: () => {},
  });
  let stopped = false;
  const stop = async () => {
    if (!stopped) await s.stop();
    stopped = true;
  };
  cleanups.push(stop);
  await s.ready;
  return Object.assign(s, { halt: stop });
}

/** Run `openshrimp app …` in this process, collecting what it prints. */
async function app(dataDir: string, action: string, id?: string, waitMs = 3000) {
  const out: string[] = [];
  const code = await appCommand(action, id, dataDir, {
    say: (l) => out.push(l),
    err: (l) => out.push(`ERR ${l}`),
    waitMs,
  });
  return { code, out: out.join("\n") };
}

describe("openshrimp app", () => {
  test("list and show read the data dir, with or without a hub", async () => {
    const d = dirs();
    expect((await app(d.data, "list")).out).toContain("No apps kept");
    const hub = await startHub(d);
    expect(await hub.apps!.keep(countdownApp())).toMatchObject({ ok: true });
    await hub.apps!.call("countdown", "set", { to: "+2h", label: "Tea" });
    await hub.halt();

    const list = await app(d.data, "list");
    expect(list.code).toBe(0);
    expect(list.out).toContain("countdown  Countdown  v1  running  1 schedule, 1 on screen");
    expect(list.out).toContain(
      "reminders  Reminders (built in)  v1  running  0 schedules, 0 on screen",
    );
    expect(list.out).toContain(
      "  may show its own widgets on the screen, keep its own small store of data and run its functions at times it sets",
    );
    expect(list.out).toContain("  actions: add, remove, list");

    const show = await app(d.data, "show", "countdown");
    expect(show.out).toContain("countdown: Countdown, version 1 (kept: 1)");
    expect(show.out).toContain("  action     set(to, label): Count down to a moment");
    expect(show.out).toContain("  schedule   over → over next ");
    expect(show.out).toContain("  on screen  card main");
    expect((await app(d.data, "show", "nope")).out).toContain('ERR There is no app "nope"');
    expect((await app(d.data, "frobnicate")).code).toBe(1);
    expect(readApps(d.data).map((a) => a.id)).toEqual(["countdown", "reminders"]);
  });

  test("changes reach a running hub within a second", async () => {
    const d = dirs();
    const hub = await startHub(d);
    await hub.apps!.keep(countdownApp());

    const paused = await app(d.data, "pause", "countdown");
    expect(paused).toEqual({ code: 0, out: 'Paused "countdown".' });
    expect(hub.apps!.get("countdown")!.paused).toBe(true);
    expect((await app(d.data, "list")).out).toContain("countdown  Countdown  v1  paused");

    expect((await app(d.data, "resume", "countdown")).out).toBe('Resumed "countdown".');
    expect(hub.apps!.get("countdown")!.paused).toBe(false);

    const approve = await app(d.data, "approve", "countdown");
    expect(approve.out).toContain('Approved "countdown": screen, store, schedule.');

    expect((await app(d.data, "remove", "reminders")).out).toContain(
      'ERR "reminders" is built into the hub: it can be paused',
    );
    expect(await app(d.data, "remove", "countdown")).toEqual({
      code: 0,
      out: 'Removed "countdown".',
    });
    expect(hub.apps!.has("countdown")).toBe(false);
    expect(queuedRequests(d.data)).toEqual([]);
  });

  test("without a hub a change waits, and the hub applies it when it starts", async () => {
    const d = dirs();
    let hub = await startHub(d);
    await hub.apps!.keep(countdownApp());
    await hub.halt();

    const queued = await app(d.data, "pause", "countdown", 300);
    expect(queued.code).toBe(0);
    expect(queued.out).toContain("the request is queued and the hub applies it when it starts");
    expect((await app(d.data, "list")).out).toContain(
      "queued for the hub (applied when it starts): pause countdown",
    );

    hub = await startHub(d);
    // Polls until applied; the limit only bounds a hang (10 s: a loaded CI runner is slow).
    for (let i = 0; i < 200 && queuedRequests(d.data).length; i++) await Bun.sleep(50);
    expect(hub.apps!.get("countdown")!.paused).toBe(true);
    expect(queuedRequests(d.data)).toEqual([]);
    expect(existsSync(join(d.data, REQUESTS_DIR))).toBe(true);
  });

  test("the CLI binary wires it up", () => {
    const d = dirs();
    const p = Bun.spawnSync(
      ["bun", join(import.meta.dir, "..", "cli.ts"), "app", "list", "--data-dir", d.data],
      { env: { ...process.env, OPENSHRIMP_DATA_DIR: "" } },
    );
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString()).toContain(`No apps kept in ${d.data}`);
  });

  test("a request file the hub cannot handle is set aside and does not block the later ones", async () => {
    const d = dirs();
    const hub = await startHub(d);
    await hub.halt();
    // Sorted first, and rm without recursive fails on a directory: it held up every request.
    mkdirSync(join(d.data, REQUESTS_DIR, "0000000000001-abcdef01.json"), { recursive: true });
    const name = writeRequest(d.data, { op: "pause", id: "reminders" });
    const again = await startHub(d);
    expect(await waitForResult(d.data, name)).toEqual({ ok: true, message: 'Paused "reminders".' });
    expect(again.apps!.get("reminders")?.paused).toBe(true);
    expect(existsSync(join(d.data, REQUESTS_DIR, "0000000000001-abcdef01.json.bad"))).toBe(true);
  });
});
