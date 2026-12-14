import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import { askHealth, HEALTHY_AFTER_MS, watchHealth } from "./health.ts";
import { LAUNCHER } from "../../launcher/fake-root.ts";
import {
  adoptLauncher,
  healthMark,
  LAUNCHER_IN_RELEASE,
  LAUNCHER_FROM,
  LAUNCHER_PREVIOUS,
  shellReads,
  writeHealthMark,
} from "./install-root.ts";
import { checkLauncher } from "./launcher-check.ts";

/** A release folder with a launcher of `text`, and a launcher there now of `now` (or none). */
function withLaunchers(root: string, version: string, text: string, now?: string) {
  const file = join(root, "releases", version, LAUNCHER_IN_RELEASE);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
  // Its stamp: the order is the prerelease number here (0.4.0-pre.3 is 3).
  writeFileSync(
    join(root, "releases", version, "RELEASE.json"),
    JSON.stringify({ version, order: Number(version.split(".").at(-1)) }),
  );
  if (now !== undefined) writeFileSync(join(root, "launcher"), now, { mode: 0o755 });
}
/** A launcher that passes its own trial: this checkout's. */
const GOOD = readFileSync(LAUNCHER, "utf8");
/** Only `sh -n` (the trial of the real one is tested below, once). */
const readsOnly = async (f: string) => shellReads(f);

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
  withLaunchers(root, "0.4.0-pre.2", GOOD, "#!/bin/sh\necho old launcher\n");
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
  // The launcher's own trial takes a few seconds.
  for (let i = 0; i < 1000 && lines.length < 2; i++) await Bun.sleep(20);
  expect(lines).toEqual([
    "release: 0.4.0-pre.2 is healthy (health mark written)",
    "release: the launcher of 0.4.0-pre.2 is in place, after its own trial (it takes effect at the launcher's next start; the one before is launcher.previous)",
  ]);
  expect(readFileSync(join(root, LAUNCHER_PREVIOUS), "utf8")).toBe(
    "#!/bin/sh\necho old launcher\n",
  );
  // Its launcher replaced the one there once it proved itself (#272 review 5).
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe(GOOD);
});

test("the launcher comes only with a release that proved itself, and only one sh reads (#272 review 5)", async () => {
  const root = temp("adopt");
  withLaunchers(root, "0.4.0-pre.2", GOOD, "#!/bin/sh\necho old\n");
  // Not proven: nothing changes.
  expect(await adoptLauncher(root, "0.4.0-pre.2", readsOnly)).toBeNull();
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe("#!/bin/sh\necho old\n");
  writeHealthMark(root, "0.4.0-pre.2", 1);
  expect(await adoptLauncher(root, "0.4.0-pre.2", readsOnly)).toContain("is in place");
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe(GOOD);
  expect(readFileSync(join(root, LAUNCHER_PREVIOUS), "utf8")).toBe("#!/bin/sh\necho old\n");
  // The same again: nothing to do.
  expect(await adoptLauncher(root, "0.4.0-pre.2", readsOnly)).toBeNull();
  // A launcher sh cannot read stays out; the one there stays.
  withLaunchers(root, "0.4.0-pre.3", "#!/bin/sh\nif then fi (\n");
  writeHealthMark(root, "0.4.0-pre.3", 1);
  expect(await adoptLauncher(root, "0.4.0-pre.3", readsOnly)).toStartWith(
    "the launcher of 0.4.0-pre.3 was not put in place (",
  );
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe(GOOD);
  expect(readdirSync(root).filter((n) => n.startsWith(".launcher"))).toEqual([]);
  expect(statSync(join(root, "launcher")).mode & 0o777).toBe(0o755);
  // A hub whose mark is there from an earlier start brings its launcher at this start (a root
  // from before launcher.from: no record of where the launcher came from).
  writeFileSync(join(root, "launcher"), "#!/bin/sh\necho older\n");
  rmSync(join(root, LAUNCHER_FROM));
  const lines: string[] = [];
  watchHealth({
    root,
    version: "0.4.0-pre.2",
    url: "http://127.0.0.1:1",
    dataOpened: true,
    brainsMade: true,
    log: (l) => lines.push(l),
    adopt: (r, v) => adoptLauncher(r, v, readsOnly),
  });
  for (let i = 0; i < 100 && lines.length < 1; i++) await Bun.sleep(10);
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe(GOOD);
  expect(lines[0]).toStartWith("release: the launcher of 0.4.0-pre.2 is in place");
});

test("going back to an older release never brings its older launcher back (review 3: 7)", async () => {
  const root = temp("adopt-older");
  withLaunchers(root, "0.4.0-pre.2", "#!/bin/sh\necho pre.2\n", "#!/bin/sh\necho first\n");
  withLaunchers(root, "0.4.0-pre.3", "#!/bin/sh\necho pre.3\n");
  writeHealthMark(root, "0.4.0-pre.2", 1);
  writeHealthMark(root, "0.4.0-pre.3", 1);
  expect(await adoptLauncher(root, "0.4.0-pre.3", readsOnly)).toContain("is in place");
  expect(readFileSync(join(root, LAUNCHER_FROM), "utf8")).toBe("0.4.0-pre.3 3\n");
  // Rolled back by hand (or by the launcher) to pre.2, which proved itself: it starts, its
  // health mark is written again, and the launcher of pre.3 stays.
  expect(await adoptLauncher(root, "0.4.0-pre.2", readsOnly)).toBeNull();
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe("#!/bin/sh\necho pre.3\n");
  expect(readFileSync(join(root, LAUNCHER_FROM), "utf8")).toBe("0.4.0-pre.3 3\n");
  // A newer one again: taken.
  withLaunchers(root, "0.4.0-pre.4", "#!/bin/sh\necho pre.4\n");
  writeHealthMark(root, "0.4.0-pre.4", 1);
  expect(await adoptLauncher(root, "0.4.0-pre.4", readsOnly)).toContain("is in place");
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe("#!/bin/sh\necho pre.4\n");
});

test("a launcher that reads but does not go back is not put in place: its own trial fails (#272 review2 4)", async () => {
  // This checkout's launcher passes its trial: healthy, crash → back, never healthy → back.
  const t0 = Date.now();
  expect(await checkLauncher(LAUNCHER)).toBeNull();
  expect(Date.now() - t0).toBeLessThan(20_000);
  const root = temp("adopt-trial");
  // One that runs current and nothing more: `sh -n` reads it, and it can never go back.
  const naive = [
    "#!/bin/sh",
    'v=$(readlink "$OPENSHRIMP_HOME/current")',
    'exec "$OPENSHRIMP_HOME/runtimes/bun-1.0.0/bun" "$OPENSHRIMP_HOME/$v/packages/hub/src/cli.ts" "$@"',
    "",
  ].join("\n");
  withLaunchers(root, "0.4.0-pre.3", naive, "#!/bin/sh\necho old\n");
  writeHealthMark(root, "0.4.0-pre.3", 1);
  const said = await adoptLauncher(root, "0.4.0-pre.3", checkLauncher);
  expect(said).toStartWith(
    "the launcher of 0.4.0-pre.3 was not put in place (its own trial failed: ",
  );
  expect(said).toContain("crash: ");
  expect(said).toContain("never: ");
  expect(readFileSync(join(root, "launcher"), "utf8")).toBe("#!/bin/sh\necho old\n");
  expect(existsSync(join(root, LAUNCHER_PREVIOUS))).toBe(false);
}, 60_000);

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
