import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// How the release workflows hold their keys (docs/agents/releases.md, "The gate" and "Key setup
// with the owner"), checked on the files themselves: a change that moves a secret into another
// job or step, runs an action after the seed is there, widens a token or loosens a gate fails
// the gate.

const dir = join(import.meta.dir, "../../.github/workflows");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  if?: string;
  uses?: string;
  environment?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
  concurrency?: { group: string };
  needs?: string | string[];
};
type Workflow = { on: Record<string, unknown>; permissions?: unknown; jobs: Record<string, Job> };

const load = (name: string) => {
  const text = readFileSync(join(dir, name), "utf8");
  return { text, w: Bun.YAML.parse(text) as Workflow };
};
const NAMES = ["release.yml", "stable.yml", "promote.yml"];

/** Where each signing key may be: its workflow, job, environment, secret and channel. */
const KEYS = [
  {
    file: "release.yml",
    job: "publish",
    environment: "prerelease",
    secret: "PRERELEASE_SIGNING_KEY",
    channel: "prerelease",
    gate: "vars.OPENSHRIMP_PUBLISH == 'prerelease'",
  },
  {
    file: "stable.yml",
    job: "publish",
    environment: "release",
    secret: "STABLE_SIGNING_KEY",
    channel: "stable",
    gate: "vars.OPENSHRIMP_PUBLISH_STABLE == 'stable'",
  },
];

describe("the release workflows", () => {
  test("no token permission by default; no pull_request_target", () => {
    for (const name of NAMES) {
      const { w } = load(name);
      expect(w.permissions).toEqual({});
      expect(Object.keys(w.on)).not.toContain("pull_request_target");
    }
  });

  test("contents: write only in the publish jobs; every other job reads at most", () => {
    for (const name of NAMES) {
      const { w } = load(name);
      for (const [id, job] of Object.entries(w.jobs)) {
        const writes = Object.entries(job.permissions ?? {}).filter(([, v]) => v === "write");
        const isPublish = KEYS.some((k) => k.file === name && k.job === id);
        expect([name, id, writes]).toEqual([name, id, isPublish ? [["contents", "write"]] : []]);
      }
    }
  });

  test("a secret appears only in its publish job, in one step, as the seed", () => {
    for (const name of NAMES) {
      const { w, text } = load(name);
      const key = KEYS.find((k) => k.file === name);
      const uses = (text.match(/\$\{\{\s*secrets\./g) ?? []).length;
      expect([name, uses]).toEqual([name, key ? 1 : 0]);
      for (const [id, job] of Object.entries(w.jobs)) {
        const withSecret = (job.steps ?? []).filter((s) => JSON.stringify(s).includes("secrets."));
        if (!key || id !== key.job) {
          expect([name, id, withSecret.length]).toEqual([name, id, 0]);
          continue;
        }
        expect(withSecret).toHaveLength(1);
        const step = withSecret[0]!;
        expect(step.env).toEqual({ OPENSHRIMP_SIGNING_SEED: `\${{ secrets.${key.secret} }}` });
        expect(step.uses).toBeUndefined();
        // It signs for its own channel, with the repository's script; nothing else runs there.
        expect(step.run).toBe(
          `nix develop -c bun scripts/release/assemble.ts sign "$RUNNER_TEMP/${key.channel === "stable" ? "stable" : "release"}" --for ${key.channel}`,
        );
      }
    }
  });

  test("the publish jobs: their environment, their gate, main only, one at a time", () => {
    for (const key of KEYS) {
      const job = load(key.file).w.jobs[key.job]!;
      expect(job.environment).toBe(key.environment);
      expect(job.if).toContain("github.repository == 'FreshlyBrewedCode/openshrimp'");
      expect(job.if).toContain("github.ref == 'refs/heads/main'");
      expect(job.if).toContain(key.gate);
      expect(job.concurrency?.group).toBe("release-publish");
    }
  });

  test("no action runs in a publish job once the seed was there", () => {
    for (const key of KEYS) {
      const steps = load(key.file).w.jobs[key.job]!.steps!;
      const at = steps.findIndex((s) => JSON.stringify(s).includes("secrets."));
      expect(at).toBeGreaterThan(0);
      expect(steps.slice(at).filter((s) => s.uses)).toEqual([]);
    }
  });

  test("only the publish jobs name an environment; promote.yml holds no secret", () => {
    for (const name of NAMES)
      for (const [id, job] of Object.entries(load(name).w.jobs))
        if (job.environment)
          expect(
            KEYS.some((k) => k.file === name && k.job === id && k.environment === job.environment),
          ).toBe(true);
  });

  test("every checkout leaves no credentials; inputs reach run lines through env only", () => {
    for (const name of NAMES) {
      const { w } = load(name);
      for (const job of Object.values(w.jobs))
        for (const s of job.steps ?? []) {
          if (s.uses?.startsWith("actions/checkout@"))
            expect(s.with?.["persist-credentials"]).toBe(false);
          expect(s.run ?? "").not.toMatch(/\$\{\{\s*(inputs|github\.event)\./);
        }
    }
  });

  test("the stable flow is started by hand only, and the pre-release's dry run promotes too", () => {
    expect(Object.keys(load("stable.yml").w.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(load("promote.yml").w.on)).toEqual(["workflow_call"]);
    const release = load("release.yml").w.jobs;
    expect(release["stable-dry-run"]?.uses).toBe("./.github/workflows/promote.yml");
    expect(release.publish!.needs).toContain("stable-dry-run");
    expect(load("stable.yml").w.jobs.promote?.uses).toBe("./.github/workflows/promote.yml");
  });
});
