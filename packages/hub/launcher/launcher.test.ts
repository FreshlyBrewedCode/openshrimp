import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CURRENT,
  EXIT_CANNOT,
  linkedRelease,
  PREVIOUS,
  readLaunch,
  readTrial,
  writeTrial,
} from "../src/update/install-root.ts";
import { fakeRelease, fakeRuntime, hubLog, LAUNCHER, link, shims, until } from "./fake-root.ts";

// The launcher (launcher.sh, POSIX sh) with a fake hub (fake-hub.ts) in a temp install root: it
// runs `current`, passes signals through, starts the new current on exit 75, and goes back to
// `previous` when a release on trial crashes twice or is not healthy in time. Under every POSIX
// shell this machine has (sh, and dash when it is there). The trial time is 3 s here (180 s for
// real), the stop time 2 s, the gap between two starts 1 s (2 for real).

const SHELLS = ["sh", ...(Bun.which("dash") ? ["dash"] : [])];
const TRIAL_SECONDS = 3;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function root(): string {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-launcher-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** Starts the launcher on `root`; its stderr is collected. */
function launch(shell: string, r: string, args = ["serve", "--port", "7975"], env = {}) {
  const p = Bun.spawn([shell, LAUNCHER, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: r,
      OPENSHRIMP_HOME: r,
      OPENSHRIMP_TRIAL_SECONDS: String(TRIAL_SECONDS),
      OPENSHRIMP_STOP_SECONDS: "2",
      OPENSHRIMP_START_GAP: "1",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let said = "";
  const reading = (async () => {
    for await (const chunk of p.stderr) said += new TextDecoder().decode(chunk);
  })();
  cleanups.push(async () => {
    p.kill("SIGKILL");
    await p.exited;
  });
  return {
    p,
    said: () => said,
    done: async () => {
      const code = await p.exited;
      await reading;
      return code;
    },
  };
}

/** An install root with A (order 1) as `previous` and B (order 2) as `current`, B on trial. */
function onTrial(b: Parameters<typeof fakeRelease>[3]) {
  const r = root();
  fakeRuntime(r);
  fakeRelease(r, "0.4.0-pre.1", 1, { mode: "healthy", afterMs: 50 });
  fakeRelease(r, "0.4.0-pre.2", 2, b);
  link(r, PREVIOUS, "0.4.0-pre.1");
  link(r, CURRENT, "0.4.0-pre.2");
  writeTrial(r, { version: "0.4.0-pre.2", from: "0.4.0-pre.1", crashes: 0 });
  return r;
}

for (const shell of SHELLS)
  describe(`the launcher under ${shell}`, () => {
    test("runs current with its flags, and passes SIGTERM through", async () => {
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      await until(() => hubLog(r).includes("0.4.0-pre.1 start --port 7975"), 10_000, "the start");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
      expect(hubLog(r)).toEqual(["0.4.0-pre.1 start --port 7975", "0.4.0-pre.1 stopped"]);
      expect(l.said()).toContain("starting 0.4.0-pre.1");
    });

    test("a hub that ends, not on trial: the launcher ends with its code", async () => {
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "crash", afterMs: 50 });
      link(r, CURRENT, "0.4.0-pre.1");
      expect(await launch(shell, r).done()).toBe(1);
      expect(hubLog(r)).toEqual(["0.4.0-pre.1 start --port 7975", "0.4.0-pre.1 crash"]);
    });

    test("a good release on trial: healthy, recorded as updated, runs on", async () => {
      const r = onTrial({ mode: "healthy", afterMs: 300 });
      const l = launch(shell, r);
      await until(() => existsSync(join(r, "launch.json")), 10_000, "launch.json");
      expect(readLaunch(r)).toMatchObject({
        outcome: "updated",
        version: "0.4.0-pre.2",
        from: "0.4.0-pre.1",
        why: null,
      });
      expect(readTrial(r)).toBeNull();
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.2");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
      expect(hubLog(r)).toEqual([
        "0.4.0-pre.2 start --port 7975",
        "0.4.0-pre.2 healthy",
        "0.4.0-pre.2 stopped",
      ]);
    });

    test("a release that crashes: started twice, then back to previous, which says why", async () => {
      const r = onTrial({ mode: "crash", afterMs: 50 });
      const t0 = Date.now();
      const l = launch(shell, r);
      await until(() => hubLog(r).includes("0.4.0-pre.1 start --port 7975"), 10_000, "going back");
      // Three starts, a gap of at least 1 s before each but the first: never a tight loop.
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2000);
      await until(() => hubLog(r).includes("0.4.0-pre.1 healthy"), 10_000, "the old hub");
      expect(hubLog(r)).toEqual([
        "0.4.0-pre.2 start --port 7975",
        "0.4.0-pre.2 crash",
        "0.4.0-pre.2 start --port 7975",
        "0.4.0-pre.2 crash",
        "0.4.0-pre.1 start --port 7975",
        "0.4.0-pre.1 healthy",
      ]);
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.1");
      expect(readTrial(r)).toBeNull();
      expect(readLaunch(r)).toMatchObject({
        outcome: "went-back",
        version: "0.4.0-pre.2",
        from: "0.4.0-pre.1",
        why: "crashed",
      });
      expect(l.said()).toContain(
        "went back from 0.4.0-pre.2 to 0.4.0-pre.1: it exited twice before it was healthy",
      );
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("a release never healthy: stopped when its time is up, back to previous", async () => {
      const r = onTrial({ mode: "never" });
      const t0 = Date.now();
      const l = launch(shell, r);
      await until(() => hubLog(r).includes("0.4.0-pre.1 start --port 7975"), 15_000, "going back");
      const took = (Date.now() - t0) / 1000;
      expect(took).toBeGreaterThanOrEqual(TRIAL_SECONDS - 0.5);
      expect(took).toBeLessThan(TRIAL_SECONDS + 4);
      expect(hubLog(r).slice(0, 2)).toEqual([
        "0.4.0-pre.2 start --port 7975",
        "0.4.0-pre.2 stopped",
      ]);
      expect(readLaunch(r)).toMatchObject({ outcome: "went-back", why: "no-health" });
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.1");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    }, 20_000);

    test("exit 75: the new current starts, on trial", async () => {
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "switch", afterMs: 100, to: "0.4.0-pre.2" });
      fakeRelease(r, "0.4.0-pre.2", 2, { mode: "healthy", afterMs: 100 });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      await until(() => readLaunch(r) !== null, 10_000, "the trial's end");
      expect(hubLog(r)).toEqual([
        "0.4.0-pre.1 start --port 7975",
        "0.4.0-pre.1 healthy",
        "0.4.0-pre.1 switch to 0.4.0-pre.2",
        "0.4.0-pre.2 start --port 7975",
        "0.4.0-pre.2 healthy",
      ]);
      expect(readLaunch(r)).toMatchObject({ outcome: "updated", version: "0.4.0-pre.2" });
      expect(l.said()).toContain("0.4.0-pre.1 asked for a restart into the new current");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("SIGTERM during a trial: passed through, not counted as a crash", async () => {
      const r = onTrial({ mode: "never" });
      const l = launch(shell, r);
      await until(() => hubLog(r).length > 0, 10_000, "the start");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
      expect(hubLog(r)).toEqual(["0.4.0-pre.2 start --port 7975", "0.4.0-pre.2 stopped"]);
      expect(readTrial(r)).toEqual({ version: "0.4.0-pre.2", from: "0.4.0-pre.1", crashes: 0 });
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.2");
    });

    test("a runtime of another version: refused in words; on trial, back to previous", async () => {
      const r = root();
      fakeRuntime(r, "1.4.2", "1.3.9");
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      expect(await l.done()).toBe(EXIT_CANNOT);
      expect(l.said()).toContain(
        `the runtime ${r}/runtimes/bun-1.4.2/bun is Bun 1.3.9, but 0.4.0-pre.1 is made for Bun 1.4.2: refused`,
      );
      expect(hubLog(r)).toEqual([]);
      // OPENSHRIMP_BUN names another Bun of the right version: taken.
      const other = fakeRuntime(r, "1.4.2", "1.4.2", join(r, "elsewhere", "bun"));
      const ok = launch(shell, r, ["serve"], { OPENSHRIMP_BUN: other });
      await until(() => hubLog(r).includes("0.4.0-pre.1 start"), 10_000, "the start");
      ok.p.kill("SIGTERM");
      expect(await ok.done()).toBe(0);
      // On trial, a release made for a Bun that is not here goes back.
      const t = onTrial({ mode: "healthy" });
      fakeRelease(t, "0.4.0-pre.3", 3, { mode: "healthy" }, { bun: "9.9.9" });
      link(t, CURRENT, "0.4.0-pre.3");
      writeTrial(t, { version: "0.4.0-pre.3", from: "0.4.0-pre.1", crashes: 0 });
      const back = launch(shell, t);
      await until(() => hubLog(t).includes("0.4.0-pre.1 healthy"), 10_000, "going back");
      expect(readLaunch(t)).toMatchObject({ outcome: "went-back", why: "runtime" });
      expect(back.said()).toContain("the runtime for 0.4.0-pre.3 is missing");
      back.p.kill("SIGTERM");
      await back.done();
    });

    test("nothing to go back to: the trial fails, said, and the launcher stops", async () => {
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.2", 2, { mode: "crash", afterMs: 20 });
      link(r, CURRENT, "0.4.0-pre.2");
      writeTrial(r, { version: "0.4.0-pre.2", from: null, crashes: 1 });
      const l = launch(shell, r);
      expect(await l.done()).toBe(EXIT_CANNOT);
      expect(readLaunch(r)).toMatchObject({ outcome: "failed", why: "crashed" });
      expect(l.said()).toContain("there is no release to go back to");
    });

    test("no current: says so, exits 78; a trial record for another release is left alone", async () => {
      const r = root();
      const l = launch(shell, r);
      expect(await l.done()).toBe(EXIT_CANNOT);
      expect(l.said()).toContain("no release to run");
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      writeTrial(r, { version: "0.4.0-pre.9", from: "0.4.0-pre.1", crashes: 0 });
      const again = launch(shell, r);
      await until(() => hubLog(r).length > 0, 10_000, "the start");
      // An installer's record for a release it has not switched to yet: not the launcher's.
      expect(readTrial(r)?.version).toBe("0.4.0-pre.9");
      expect(hubLog(r)).toEqual(["0.4.0-pre.1 start --port 7975"]);
      again.p.kill("SIGTERM");
      expect(await again.done()).toBe(0);
    });

    test("another command: the current release's CLI once, under the launcher's name", async () => {
      const r = onTrial({ mode: "crash" });
      const l = launch(shell, r, ["update", "status"]);
      expect(await l.done()).toBe(0);
      expect(hubLog(r)).toEqual(["0.4.0-pre.2 ran update status launcher=1"]);
      // Not a start: the trial is untouched.
      expect(readFileSync(join(r, "trial"), "utf8")).toContain("crashes=0");
    });
    test("the trial record goes only while it names the release tried (#272 review 1)", async () => {
      const r = onTrial({ mode: "healthy", afterMs: 800 });
      fakeRelease(r, "0.4.0-pre.3", 3, { mode: "healthy" });
      const l = launch(shell, r);
      await until(() => hubLog(r).includes("0.4.0-pre.2 start --port 7975"), 10_000, "the start");
      // Meanwhile an install wrote the record for the next release (it would have to have been
      // refused, but the launcher must not lose it either way).
      writeTrial(r, { version: "0.4.0-pre.3", from: "0.4.0-pre.2", crashes: 0 });
      await until(() => readLaunch(r) !== null, 10_000, "the trial's end");
      expect(readLaunch(r)).toMatchObject({ outcome: "updated", version: "0.4.0-pre.2" });
      expect(readTrial(r)).toEqual({ version: "0.4.0-pre.3", from: "0.4.0-pre.2", crashes: 0 });
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("exit 75 with nothing switched: a failure, never a restart loop (#272 review 2)", async () => {
      // Not on trial: one start, then the launcher ends with 1 (systemd's back-off restarts it).
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "exit75", afterMs: 50 });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      expect(await l.done()).toBe(1);
      expect(hubLog(r)).toEqual(["0.4.0-pre.1 start --port 7975", "0.4.0-pre.1 exit 75"]);
      expect(l.said()).toContain("neither current nor the trial record changed");
      // On trial: each such exit counts as one before the mark; two, and it goes back.
      const t = onTrial({ mode: "exit75", afterMs: 50 });
      const back = launch(shell, t);
      await until(() => hubLog(t).includes("0.4.0-pre.1 healthy"), 10_000, "going back");
      expect(hubLog(t).filter((x) => x === "0.4.0-pre.2 start --port 7975")).toHaveLength(2);
      expect(readLaunch(t)).toMatchObject({ outcome: "went-back", why: "crashed" });
      back.p.kill("SIGTERM");
      expect(await back.done()).toBe(0);
    });

    test("a stop before the hub starts: nothing is started (#272 review 4)", async () => {
      // SIGTERM while the runtime's version is checked (a slow --version).
      const r = root();
      fakeRuntime(r, "1.4.2", "1.4.2", undefined, { slowVersion: 1 });
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      await Bun.sleep(400);
      l.p.kill("SIGTERM");
      const code = await Promise.race([l.done(), Bun.sleep(6000).then(() => "hung")]);
      expect(code).toBe(0);
      expect(hubLog(r)).toEqual([]);
      expect(l.said()).toContain("stopped before 0.4.0-pre.1 was started");
      // SIGTERM in the gap before the second start of a crashing release on trial.
      const t = onTrial({ mode: "crash", afterMs: 20 });
      const g = launch(shell, t, ["serve"], { OPENSHRIMP_START_GAP: "3" });
      await until(() => hubLog(t).includes("0.4.0-pre.2 crash"), 10_000, "the crash");
      g.p.kill("SIGTERM");
      const c2 = await Promise.race([g.done(), Bun.sleep(6000).then(() => "hung")]);
      expect(c2).toBe(0);
      expect(hubLog(t)).toEqual(["0.4.0-pre.2 start", "0.4.0-pre.2 crash"]);
      expect(readTrial(t)?.crashes).toBe(1);
    });

    test("a wall clock that jumps does not end a trial (#272 review 8)", async () => {
      const r = onTrial({ mode: "healthy", afterMs: 1500 });
      // `date +%s` jumps a day ahead after its first answer.
      const shim = shims(join(r, "shim"), {
        date: `n=$(cat "${r}/date-calls" 2>/dev/null || echo 0); echo $((n + 1)) > "${r}/date-calls"\nif [ "$1" = +%s ] && [ "$n" -gt 0 ]; then echo $(( $("$REAL" +%s) + 86400 )); else exec "$REAL" "$@"; fi`,
      });
      const l = launch(shell, r, ["serve"], { PATH: `${shim}:${process.env.PATH ?? ""}` });
      await until(() => readLaunch(r) !== null, 10_000, "the trial's end");
      expect(readLaunch(r)).toMatchObject({ outcome: "updated", version: "0.4.0-pre.2" });
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.2");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("a trial record that cannot be written: back now, not started again (#272 review 9)", async () => {
      const r = onTrial({ mode: "crash", afterMs: 20 });
      // A full disk, for the trial record only: its rename fails.
      const shim = shims(join(r, "shim"), {
        mv: 'for a in "$@"; do case $a in */.trial.*) echo "mv: No space left on device" >&2; exit 1 ;; esac; done\nexec "$REAL" "$@"',
      });
      const l = launch(shell, r, ["serve"], { PATH: `${shim}:${process.env.PATH ?? ""}` });
      await until(() => hubLog(r).includes("0.4.0-pre.1 healthy"), 10_000, "going back");
      expect(hubLog(r).filter((x) => x.startsWith("0.4.0-pre.2 start"))).toHaveLength(1);
      expect(readLaunch(r)).toMatchObject({ outcome: "went-back", why: "record" });
      expect(linkedRelease(r, CURRENT)).toBe("0.4.0-pre.1");
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("it starts the release it read, even if current is switched meanwhile (#272 review 10)", async () => {
      const r = root();
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      fakeRelease(r, "0.4.0-pre.2", 2, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.2");
      // The runtime check switches `current` (as an install could, between the two steps).
      fakeRuntime(r, "1.4.2", "1.4.2", undefined, {
        onVersion: `[ -e "${r}/switched" ] || { touch "${r}/switched"; ln -sfn releases/0.4.0-pre.1 "${r}/current"; }`,
      });
      const l = launch(shell, r);
      await until(() => hubLog(r).length > 0, 10_000, "the start");
      expect(hubLog(r)).toEqual(["0.4.0-pre.2 start --port 7975"]);
      l.p.kill("SIGTERM");
      expect(await l.done()).toBe(0);
    });

    test("an mv without -T: refused in words before anything starts (#272 review 13)", async () => {
      const r = root();
      fakeRuntime(r);
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      const shim = shims(join(r, "shim"), {
        mv: 'for a in "$@"; do case $a in -*T*) echo "mv: illegal option -- T" >&2; exit 1 ;; esac; done\nexec "$REAL" "$@"',
      });
      const l = launch(shell, r, ["serve"], { PATH: `${shim}:${process.env.PATH ?? ""}` });
      expect(await l.done()).toBe(EXIT_CANNOT);
      expect(l.said()).toContain("this system's mv cannot replace a link in one step (mv -T");
      expect(hubLog(r)).toEqual([]);
      expect(existsSync(join(r, `.mvprobe`))).toBe(false);
    });

    test("no runtime: says what to set for a service (#272 review 3)", async () => {
      const r = root();
      fakeRelease(r, "0.4.0-pre.1", 1, { mode: "never" });
      link(r, CURRENT, "0.4.0-pre.1");
      const l = launch(shell, r);
      expect(await l.done()).toBe(EXIT_CANNOT);
      expect(l.said()).toContain(
        "set OPENSHRIMP_BUN to a Bun 1.4.2 (for a service: Environment=OPENSHRIMP_BUN=<path> in its unit)",
      );
    });
    test("no stray sleep is left behind: the stop timer's and the ticker's go with them", async () => {
      const r = onTrial({ mode: "never" });
      // Every sleep the launcher starts notes its process id.
      const shim = shims(join(r, "shim"), {
        sleep: `echo $$ >> "${r}/sleeps"\nexec "$REAL" "$@"`,
      });
      // A long stop timer (20 s for real), so a sleep it left behind would still run.
      const l = launch(shell, r, ["serve"], {
        PATH: `${shim}:${process.env.PATH ?? ""}`,
        OPENSHRIMP_STOP_SECONDS: "10",
      });
      // Not healthy in time: stopped (the stop timer runs), back to pre.1, then stopped.
      await until(() => hubLog(r).includes("0.4.0-pre.1 healthy"), 15_000, "going back");
      l.p.kill("SIGTERM");
      // Not l.done(): a sleep left behind holds the launcher's stderr open, and that would wait for it.
      expect(await l.p.exited).toBe(0);
      await Bun.sleep(300);
      const pids = readFileSync(join(r, "sleeps"), "utf8").trim().split("\n").map(Number);
      expect(pids.length).toBeGreaterThan(2);
      const alive = pids.filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
      expect(alive).toEqual([]);
      await l.done();
    }, 20_000);
  });
