import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler } from "../schedule.ts";
import { ManualClock } from "../test-kit.ts";
import type { HubVersion } from "../version.ts";
import { CHECK_NOW_MS, DAILY_ID, ReleaseChecks, UPDATES_OWNER } from "./checks.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import type { ReleaseKeyLists } from "./release-keys.ts";
import {
  checkMinutes,
  loadSettings,
  saveSettings,
  STATE_DIR,
  STATE_FILE,
  UPDATES_FILE,
  writeJson,
} from "./settings.ts";

// The release check as the hub runs it: the daily check in the data dir's scheduler (a manual
// clock, UTC), the settings in the config dir, the state in the state dir (all temp dirs), a
// fake GitHub that counts requests.

const stableKey = fixtureKey();
const preKey = fixtureKey();
const KEYS: ReleaseKeyLists = { stable: [stableKey.public], prerelease: [preKey.public] };
const NO_KEYS: ReleaseKeyLists = { stable: [], prerelease: [] };
const HUB_ID = new Uint8Array(16).fill(7);
const MINUTES = checkMinutes(HUB_ID);
const AT = `04:${String(MINUTES).padStart(2, "0")}`;
/** A checkout 4 commits after v0.3.0. */
const CHECKOUT: HubVersion = {
  version: "0.3.0+4.abc1234-dev",
  order: 0,
  kind: "checkout",
};
const RELEASE: HubVersion = {
  version: "0.4.0-pre.2",
  order: 2,
  kind: "release",
};

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-checks-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

interface Rig {
  config: string;
  data: string;
  state: string;
  clock: ManualClock;
  github: FakeGitHub;
  log: string[];
}

function rig(): Rig {
  // Monday 2026-12-14, 10:00 UTC.
  return {
    config: temp("config"),
    data: temp("data"),
    state: temp("state"),
    clock: new ManualClock(Date.UTC(2026, 11, 14, 10, 0)),
    github: new FakeGitHub(),
    log: [],
  };
}

/** A hub's check on the rig (a new one is a restart). */
function open(
  r: Rig,
  o: { version?: HubVersion; keys?: ReleaseKeyLists; scheduler?: boolean; timeZone?: string } = {},
) {
  const scheduler =
    o.scheduler === false ? null : new Scheduler({ dir: r.data, clock: r.clock, timeZone: "UTC" });
  const checks = new ReleaseChecks({
    configDir: r.config,
    stateDir: r.state,
    hubId: HUB_ID,
    version: o.version ?? CHECKOUT,
    clock: r.clock,
    log: (l) => r.log.push(l),
    scheduler,
    keys: o.keys ?? KEYS,
    fetch: r.github.fetch,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  });
  checks.start();
  scheduler?.start();
  cleanups.push(async () => {
    await checks.stop();
    await scheduler?.stop();
  });
  return { checks, scheduler };
}

function publish(r: Rig, version: string, order: number) {
  const pre = version.includes("-pre.");
  r.github.add({
    version,
    prerelease: pre,
    files: makeRelease({ version, order, key: pre ? preKey : stableKey }),
  });
}

/** Moves the manual clock on in steps the scheduler sleeps (a minute), letting each check run. */
async function advance(r: Rig, s: Scheduler | null, ms: number) {
  const end = r.clock.now() + ms;
  while (r.clock.now() < end) {
    r.clock.advance(Math.min(60_000, end - r.clock.now()));
    await s?.idle();
  }
}
const at = (iso: string) => Date.parse(iso);

describe("the daily check", () => {
  test("fires at its time (04:00 and this hub's minutes), once a day, and finds the release", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    const { checks, scheduler } = open(r);
    const firstNext = at(`2026-12-15T${AT}:00Z`);
    expect(checks.next()).toBe(firstNext);
    expect(checks.state().settings).toEqual({
      check: true,
      at: AT,
      atDefault: true,
      channel: "stable",
      automatic: false,
    });
    await advance(r, scheduler, firstNext - r.clock.now() - 60_000);
    expect(r.github.requests).toEqual([]); // nothing before its time
    await advance(r, scheduler, 60_000);
    expect(r.github.requests.length).toBeGreaterThan(0);
    const s = checks.state();
    expect(s.last?.at).toBe(firstNext);
    expect(s.available).toEqual({
      version: "0.4.0",
      channel: "stable",
      text: "Update available: 0.4.0, update it your way (this hub runs from a git checkout).",
    });
    expect(s.summary).toBe(s.available!.text);
    expect(r.github.bigRequests).toEqual([]);
    // The next day, once more: a conditional request (304) for the unchanged list.
    const before = r.github.requests.length;
    await advance(r, scheduler, 24 * 3600_000);
    expect(r.github.requests.length).toBeGreaterThan(before);
    expect(r.github.notModified).toBe(1);
    expect(checks.next()).toBe(firstNext + 2 * 24 * 3600_000);
  });

  test("its time is a setting; the switch turns it off and on again", async () => {
    const r = rig();
    const { checks, scheduler } = open(r);
    const said = checks.change({ at: "22:30" }, "test");
    expect(said.said).toBe("The daily check runs at 22:30 (this hub's local time).");
    expect(checks.next()).toBe(at("2026-12-14T22:30:00Z"));
    expect(checks.change({ check: false }, "test").said).toBe(
      "The daily check is off: this hub calls GitHub only when you ask it to check.",
    );
    expect(scheduler!.get(UPDATES_OWNER, DAILY_ID)).toBeUndefined();
    expect(checks.state().next).toBeNull();
    await advance(r, scheduler, 2 * 24 * 3600_000);
    expect(r.github.requests).toEqual([]);
    checks.change({ check: true, at: null }, "test");
    expect(checks.next()).toBe(at(`2026-12-17T${AT}:00Z`));
    expect(loadSettings(r.config).settings).toEqual({
      check: true,
      at: null,
      channel: "stable",
      automatic: false,
    });
  });

  test("a failed check says so in one line and waits for the next day: no retries", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    r.github.down = true;
    const { checks, scheduler } = open(r);
    await advance(r, scheduler, at(`2026-12-15T${AT}:00Z`) - r.clock.now());
    const s = checks.state();
    expect(s.last?.ok).toBe(false);
    expect(s.last?.text).toBe(
      `The update check failed: could not reach GitHub: api.github.com did not answer (fetch failed: connect ECONNREFUSED); the next check is the daily one at ${AT}.`,
    );
    expect(r.log.filter((l) => l.startsWith("updates: the daily check:"))).toEqual([
      `updates: the daily check: ${s.last!.text}`,
    ]);
    const asked = r.github.requests.length;
    expect(asked).toBe(1);
    await advance(r, scheduler, 6 * 3600_000); // the scheduler's retries would come in minutes
    expect(r.github.requests.length).toBe(asked);
    r.github.down = false;
    await advance(r, scheduler, 18 * 3600_000);
    expect(checks.state().last?.ok).toBe(true);
    expect(checks.state().available?.version).toBe("0.4.0");
  });

  test("a hub that was down at the check's time checks once when it starts again", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    const first = open(r);
    await first.checks.stop();
    await first.scheduler!.stop();
    r.clock.t = at("2026-12-16T12:00:00Z"); // two missed checks
    const { checks, scheduler } = open(r);
    await scheduler!.idle();
    expect(checks.state().last?.at).toBe(at("2026-12-16T12:00:00Z"));
    expect(r.github.requests.filter((u) => u.includes("api.github.com")).length).toBe(1);
  });
});

describe("what a check says", () => {
  test("a checkout, a Nix build: update it your way; a release: not by itself yet; nothing newer: up to date", async () => {
    const r = rig();
    publish(r, "0.4.0-pre.2", 2);
    const pre = (v: HubVersion) => {
      const { checks } = open(r, { version: v, scheduler: false });
      checks.change({ channel: "prerelease" }, "test");
      return checks;
    };
    const nix = await pre({ version: "0.4.0-pre.1", order: 1, kind: "nix" }).check("test");
    expect(nix.text).toBe(
      "Update available: 0.4.0-pre.2, update it your way (this hub runs from a Nix build).",
    );
    r.clock.advance(CHECK_NOW_MS); // the same state dir: within a minute it would answer from the last check
    expect((await pre(RELEASE).check("test2")).text).toBe(
      "Up to date: 0.4.0-pre.2 is the newest on the pre-release channel.",
    );
    publish(r, "0.4.0-pre.3", 3);
    r.clock.advance(CHECK_NOW_MS);
    expect((await pre(RELEASE).check("test3")).text).toBe(
      "Update available: 0.4.0-pre.3. One Yes updates the hub, then every shrimp: openshrimp update install, or Update in the phone app.",
    );
  });

  test("after the hub updated to what the last check found, nothing says it is available (#270)", async () => {
    const r = rig();
    publish(r, "0.4.0-pre.2", 2);
    const before = open(r, { version: { version: "0.4.0-pre.1", order: 1, kind: "release" } });
    before.checks.change({ channel: "prerelease" }, "test");
    await before.checks.check("test");
    expect(before.checks.state().summary).toStartWith("Update available: 0.4.0-pre.2.");
    // The hub restarts into what it found: the stored sentence is no longer true.
    await before.checks.stop();
    const after = open(r, { version: RELEASE });
    const st = after.checks.state();
    expect(st.available).toBeNull();
    expect(st.summary).toBe("Up to date: 0.4.0-pre.2 is the newest on the pre-release channel.");
    expect(st.last?.text).toBe(st.summary);
    // The zone the daily check runs in (the scheduler's).
    expect(st.zone).toBe("UTC");
    // A check that failed keeps its own words.
    r.github.down = true;
    r.clock.advance(CHECK_NOW_MS);
    await after.checks.check("test2");
    expect(after.checks.state().last?.text).toStartWith("The update check failed");
  });

  test("'Up to date' only for the channel that check looked at, and the version it found (#270)", async () => {
    const r = rig();
    publish(r, "0.4.0-pre.2", 2);
    const before = open(r, { version: { version: "0.4.0-pre.1", order: 1, kind: "release" } });
    before.checks.change({ channel: "prerelease" }, "test");
    await before.checks.check("test");
    const said = before.checks.state().last!.text;
    await before.checks.stop();
    // Switched to stable since: that check never looked at stable, so its words stay.
    const switched = open(r, { version: RELEASE });
    switched.checks.change({ channel: "stable" }, "test");
    expect(switched.checks.state().last?.text).toBe(said);
    await switched.checks.stop();
    // Back on the pre-release channel, but the hub runs another version than the one found.
    const other = open(r, { version: { version: "0.4.0-pre.3", order: 3, kind: "release" } });
    other.checks.change({ channel: "prerelease" }, "test");
    expect(other.checks.state().last?.text).toBe(said);
  });

  test("without a scheduler, the hub's time zone is the one it was given", () => {
    const r = rig();
    const { checks } = open(r, { scheduler: false, timeZone: "America/New_York" });
    expect(checks.state().zone).toBe("America/New_York");
  });

  test("a checkout is compared by the release tag it is based on; with none, that is said", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    const said = async (version: string) => {
      r.clock.advance(CHECK_NOW_MS);
      const { checks } = open(r, {
        version: { version, order: 0, kind: "checkout" },
        scheduler: false,
      });
      return (await checks.check("t")).text;
    };
    expect(await said("0.3.0+4.abc1234-dev")).toBe(
      "Update available: 0.4.0, update it your way (this hub runs from a git checkout).",
    );
    // Based on the release itself, or ahead of it: nothing to update.
    expect(await said("0.4.0+12.abc1234-dev")).toBe(
      "Up to date: 0.4.0+12.abc1234-dev is the newest on the stable channel.",
    );
    expect(await said("0.4.1-pre.2-dev")).toBe(
      "Up to date: 0.4.1-pre.2-dev is the newest on the stable channel.",
    );
    expect(await said("0.0.0-dev")).toBe(
      "A release exists: 0.4.0. This hub runs from a git checkout with no release tag behind it, so whether it is older cannot be told: update it your way if it is.",
    );
  });

  test("Check now reaches GitHub at most once a minute; one check at a time", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    const { checks } = open(r, { scheduler: false });
    const [a, b] = await Promise.all([checks.check("phone"), checks.check("cli")]);
    expect(a).toEqual(b);
    const asked = r.github.requests.length;
    expect(await checks.check("phone")).toEqual(a);
    expect(r.github.requests.length).toBe(asked);
    r.clock.advance(CHECK_NOW_MS);
    await checks.check("phone");
    expect(r.github.requests.length).toBeGreaterThan(asked);
  });

  test("switching the channel back and forth does not reach GitHub more than once a minute", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    publish(r, "0.4.1-pre.1", 6);
    const { checks } = open(r, { scheduler: false });
    await checks.check("phone");
    const asked = r.github.requests.length;
    for (const channel of ["prerelease", "stable", "prerelease"] as const) {
      checks.change({ channel }, "phone");
      await checks.check("phone");
    }
    expect(r.github.requests.length).toBe(asked);
    expect((await checks.check("phone")).text).toBe(
      "Checked less than a minute ago (on the stable channel): ask again in a minute to check the pre-release channel.",
    );
    r.clock.advance(CHECK_NOW_MS);
    expect((await checks.check("phone")).text).toContain("0.4.1-pre.1");
  });

  test("a replayed older index never takes back what was seen; it is logged", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    publish(r, "0.4.1", 6);
    const { checks } = open(r, { scheduler: false });
    expect((await checks.check("t")).text).toContain("0.4.1");
    r.github.releases.shift(); // 0.4.1 is gone; GitHub (or someone in between) offers 0.4.0 again
    r.clock.advance(CHECK_NOW_MS);
    const again = await checks.check("t");
    expect(again.ok).toBe(true);
    expect(checks.state().available?.version).toBe("0.4.1");
    expect(
      r.log.some(
        (l) =>
          l.includes("offers 0.4.0 as the newest stable release, older than 0.4.1") &&
          l.includes("ignored"),
      ),
    ).toBe(true);
  });

  test("switching to pre-release says what it means; stable again keeps the version it runs", async () => {
    const r = rig();
    const { checks } = open(r, { scheduler: false });
    expect(checks.change({ channel: "prerelease" }, "t").said).toBe(
      "This hub now follows the pre-release channel: it runs what the main branch ships, checked only to come from this repository's CI, with nobody approving each release.",
    );
    expect(checks.state().channels.map((c) => c.id)).toEqual(["stable", "prerelease"]);
    expect(checks.change({ channel: "stable" }, "t").said).toContain("keeps the version it runs");
    expect(checks.change({ automatic: true }, "t").said).toBe(
      `Automatic updates are on: at the daily check's time (${checks.state().settings.at}), a newer release is installed without asking, the hub first, then every shrimp (each when it is plugged in or above 50 %). Only a release install of the hub updates itself.`,
    );
    expect(checks.change({}, "t").said).toBe("Nothing changed.");
  });
});

describe("never in the hub's way", () => {
  // Root writes through a read-only folder: there the failure cannot be made this way.
  const asRoot = process.getuid?.() === 0;

  test.skipIf(asRoot)(
    "a schedule file that cannot be written: one line, the hub goes on without the daily check",
    async () => {
      const r = rig();
      const dir = join(r.data, "schedules");
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o500);
      cleanups.push(() => chmodSync(dir, 0o700));
      publish(r, "0.4.0", 5);
      const { checks } = open(r); // start() must not throw
      expect(checks.next()).toBeNull();
      const lines = r.log.filter((l) => l.includes("the daily check could not be set up"));
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain("the hub runs without it (openshrimp update check still works)");
      expect(checks.startLine()).toContain("the daily check could not be set up");
      expect(checks.state().summary).toContain("Check now still works");
      // Check now works; a change of the settings is kept, and says the schedule waits.
      expect((await checks.check("t")).text).toContain("Update available: 0.4.0");
      expect(checks.change({ at: "05:00" }, "t").said).toContain(
        "The daily check could not be scheduled",
      );
      expect(loadSettings(r.config).settings.at).toBe("05:00");
    },
  );

  test.skipIf(asRoot)(
    "a broken settings file in a read-only config dir is logged once, not on every read",
    () => {
      const r = rig();
      writeFileSync(join(r.config, UPDATES_FILE), "{ not json");
      chmodSync(r.config, 0o500);
      cleanups.push(() => chmodSync(r.config, 0o700));
      const { checks } = open(r, { scheduler: false });
      for (let i = 0; i < 20; i++) checks.state();
      const said = r.log.filter((l) => l.includes(UPDATES_FILE) && l.includes("not a JSON object"));
      expect(said.length).toBe(1);
      expect(checks.settings().channel).toBe("stable");
    },
  );

  test("settings with a wrong field are said once, until the file changes", () => {
    const r = rig();
    writeFileSync(join(r.config, UPDATES_FILE), JSON.stringify({ check: "yes" }));
    const { checks } = open(r, { scheduler: false });
    for (let i = 0; i < 5; i++) checks.state();
    const wrong = () => r.log.filter((l) => l.includes('"check" is not true or false')).length;
    expect(wrong()).toBe(1);
    writeFileSync(join(r.config, UPDATES_FILE), JSON.stringify({ check: "no", at: "1" }));
    checks.state();
    expect(wrong()).toBe(2);
  });
});

describe("a hub with no release key built in (the hub on main today)", () => {
  test("the daily check runs and calls nothing; it can never report an update", async () => {
    const r = rig();
    publish(r, "0.4.0", 5);
    const { checks, scheduler } = open(r, { keys: NO_KEYS });
    expect(checks.startLine()).toBe(
      `daily check at ${AT}, stable channel: no release key is built in yet, so it calls nothing (openshrimp update settings --check off)`,
    );
    await advance(r, scheduler, 3 * 24 * 3600_000);
    checks.change({ channel: "prerelease" }, "t");
    r.clock.advance(CHECK_NOW_MS);
    const now = await checks.check("t");
    expect(r.github.requests).toEqual([]);
    expect(now.text).toBe(
      "No release key is built into this hub yet, so it trusts no release: nothing was checked.",
    );
    const s = checks.state();
    expect(s.available).toBeNull();
    expect(s.summary).toBe(
      "No release key is built into this hub yet, so it cannot check for releases.",
    );
  });
});

describe("settings and state across restarts and versions", () => {
  test("survive a restart", async () => {
    const r = rig();
    publish(r, "0.4.0-pre.3", 3);
    const a = open(r, { scheduler: false });
    a.checks.change({ channel: "prerelease", at: "03:15", automatic: true }, "t");
    await a.checks.check("t");
    const before = a.checks.state();
    await a.checks.stop();
    const b = open(r);
    const after = b.checks.state();
    expect(after.settings).toEqual({ ...before.settings });
    expect(after.last).toEqual(before.last);
    expect(after.available?.version).toBe("0.4.0-pre.3");
    expect(b.checks.next()).toBe(at("2026-12-15T03:15:00Z"));
  });

  test("a state file from a newer hub: what it knows is read, the rest kept on writing", async () => {
    const r = rig();
    publish(r, "0.4.1", 6);
    const file = join(r.state, STATE_DIR, STATE_FILE);
    mkdirSync(join(r.state, STATE_DIR), { recursive: true });
    const commit = "b".repeat(40);
    writeFileSync(
      file,
      JSON.stringify({
        v: 3,
        last: { at: 5, ok: true, text: "from the future", channel: "stable", phase: "x" },
        seen: { stable: { version: "0.4.0", order: 5, commit, at: 4 }, nightly: { order: 99 } },
        github: { etag: '"a"', candidates: [], extra: 1 },
        staged: { version: "0.4.0", files: ["a"] },
      }),
    );
    const { checks } = open(r, { scheduler: false });
    expect(checks.state().last).toEqual({ at: 5, ok: true, text: "from the future" });
    expect(checks.state().available?.version).toBe("0.4.0");
    await checks.check("t");
    const written = JSON.parse(readFileSync(file, "utf8"));
    expect(written.v).toBe(3);
    expect(written.staged).toEqual({ version: "0.4.0", files: ["a"] });
    expect(written.seen.stable.version).toBe("0.4.1");
    expect(written.seen.nightly).toBeUndefined(); // a channel it does not know is not a seen index
  });

  test("an older or broken state file never stops the hub", async () => {
    const r = rig();
    const file = join(r.state, STATE_DIR, STATE_FILE);
    mkdirSync(join(r.state, STATE_DIR), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ last: "yesterday", seen: { stable: { version: 4 } }, github: 7 }),
    );
    const a = open(r, { scheduler: false });
    expect(a.checks.state().last).toBeNull();
    expect(r.log.some((l) => l.includes("last, seen.stable, github did not read"))).toBe(true);
    writeFileSync(file, "{ not json");
    const b = open(r, { scheduler: false });
    expect(b.checks.state().last).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(
      readdirSync(join(r.state, STATE_DIR)).some((f) => f.startsWith("state.json.corrupt-")),
    ).toBe(true);
  });

  test("a settings file with a wrong field or a newer one's fields: defaults where wrong, the rest kept", () => {
    const r = rig();
    writeFileSync(
      join(r.config, UPDATES_FILE),
      JSON.stringify({
        check: "yes",
        channel: "nightly",
        at: "25:00",
        automatic: false,
        window: "night",
      }),
    );
    const l = loadSettings(r.config);
    expect(l.settings).toEqual({ check: true, at: null, channel: "stable", automatic: false });
    expect(l.problems).toEqual([
      `${UPDATES_FILE}: "check" is not true or false; true applies`,
      `${UPDATES_FILE}: "at" is not a time "hh:mm" or null; null applies`,
      `${UPDATES_FILE}: "channel" is not "stable" or "prerelease"; "stable" applies`,
    ]);
    saveSettings(r.config, { channel: "prerelease" });
    expect(JSON.parse(readFileSync(join(r.config, UPDATES_FILE), "utf8"))).toEqual({
      check: true,
      channel: "prerelease",
      at: null,
      automatic: false,
      window: "night",
    });
    const { checks } = open(r, { scheduler: false });
    expect(checks.state().settings.channel).toBe("prerelease");
  });
});

describe("writeJson", () => {
  test("a rename that fails leaves no temp file behind", () => {
    const d = temp("writejson");
    // A non-empty folder where the file goes: the rename fails.
    const file = join(d, "hub.pid");
    mkdirSync(join(file, "in-the-way"), { recursive: true });
    expect(() => writeJson(file, { pid: 1 })).toThrow();
    expect(readdirSync(d)).toEqual(["hub.pid"]);
    // And one that works leaves only the file.
    const ok = join(d, "ok.json");
    writeJson(ok, { pid: 1 });
    expect(readdirSync(d).sort()).toEqual(["hub.pid", "ok.json"]);
  });
});
