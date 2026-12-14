import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import { askHealth, HEALTHY_AFTER_MS, watchHealth } from "./health.ts";
import { healthMark } from "./install-root.ts";

// The health mark: a real hub (in-process, port 0, temp dirs) asks its own /health on loopback
// after its time up (shortened here) and writes `<root>/health/<version>.ok`; a hub whose
// /health does not answer, or that stops first, writes nothing.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-health-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

function hub() {
  const serving = serve({
    port: 0,
    tokens: new TokenStore(temp("config")),
    dataDir: temp("data"),
    builtins: false,
    version: "0.4.0-pre.2",
    log: () => {},
  });
  cleanups.push(() => serving.stop());
  return serving;
}

test("healthy: /health answers at this version, data and brains there, its time up", async () => {
  expect(HEALTHY_AFTER_MS).toBe(120_000);
  const serving = hub();
  const root = temp("root");
  const lines: string[] = [];
  const stop = watchHealth({
    root,
    version: "0.4.0-pre.2",
    url: serving.url,
    dataOpened: serving.data !== null,
    brainsMade: true,
    log: (l) => lines.push(l),
    afterMs: 50,
  });
  cleanups.push(stop);
  const mark = healthMark(root, "0.4.0-pre.2");
  for (let i = 0; i < 100 && !existsSync(mark); i++) await Bun.sleep(20);
  expect(JSON.parse(readFileSync(mark, "utf8"))).toMatchObject({ v: 1, version: "0.4.0-pre.2" });
  expect(lines).toEqual(["release: 0.4.0-pre.2 is healthy (health mark written)"]);
});

test("not healthy: another version, no answer, no data dir, or stopped first: no mark", async () => {
  const serving = hub();
  expect(await askHealth(serving.url, "0.4.0-pre.3")).toBe("/health says version 0.4.0-pre.2");
  expect(await askHealth("http://127.0.0.1:1", "0.4.0-pre.2")).toStartWith(
    "/health did not answer",
  );
  const root = temp("root");
  const lines: string[] = [];
  const stopWrong = watchHealth({
    root,
    version: "0.4.0-pre.3",
    url: serving.url,
    dataOpened: true,
    brainsMade: true,
    log: (l) => lines.push(l),
    afterMs: 10,
    retryMs: 20,
  });
  await Bun.sleep(200);
  stopWrong();
  expect(existsSync(join(root, "health"))).toBe(false);
  // Said once, not at every retry.
  expect(lines).toEqual(["release: not healthy yet: /health says version 0.4.0-pre.2"]);
  const noData: string[] = [];
  watchHealth({
    root,
    version: "0.4.0-pre.2",
    url: serving.url,
    dataOpened: false,
    brainsMade: true,
    log: (l) => noData.push(l),
    afterMs: 10,
  });
  expect(noData).toEqual(["release: not healthy: the data dir did not open; no health mark"]);
  const early = watchHealth({
    root,
    version: "0.4.0-pre.2",
    url: serving.url,
    dataOpened: true,
    brainsMade: true,
    log: () => {},
    afterMs: 100,
  });
  early();
  await Bun.sleep(200);
  expect(existsSync(healthMark(root, "0.4.0-pre.2"))).toBe(false);
});
