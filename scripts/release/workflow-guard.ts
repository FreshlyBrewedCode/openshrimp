// Part of the gate: how the workflows may hold the release keys (docs/agents/releases.md, "The
// gate"), checked on every file in .github/workflows/, a new one included. A change that moves a
// secret into another job or step, hands secrets to a called workflow, runs an action after the
// seed is there, widens a token, names a release environment elsewhere or loosens a gate fails.
//
// What it pins:
//   - every workflow: `permissions: {}` at the top; no `pull_request_target`, no `workflow_run`;
//     no job hands secrets on (`secrets:`, `secrets: inherit`); no called workflow takes any;
//   - `secrets` appears in an expression only in the two signing steps, each its own seed;
//     `github.token` only in the jobs listed below;
//   - an environment only where listed (`prerelease` and `release` on the two signing jobs);
//   - a `write` permission only where listed (`contents: write` on the two publish jobs);
//   - the signing and publishing jobs' `if`, exactly; `on:` of release.yml, stable.yml and
//     promote.yml, exactly (descriptions aside);
//   - a signing job: its environment, `contents: read`, the one signing step as written, no
//     action from it to the end; a publishing job: no environment, no secret, the group every
//     publish shares;
//   - every checkout without persisted credentials; no `inputs.` or `github.event.` expression in
//     a `run:` line (they reach it through `env:`).
//
// Run: bun scripts/release/workflow-guard.ts   (lint, `bun run check`; scripts/release/
// workflows.test.ts runs it on the files and on mutations of them)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const GATE = "github.repository == 'FreshlyBrewedCode/openshrimp'";
const MAIN = "github.ref == 'refs/heads/main'";

/** The jobs that hold a key: one each, in its environment, its one signing step. */
export const SIGNING = [
  {
    file: "release.yml",
    job: "sign",
    environment: "prerelease",
    secret: "PRERELEASE_SIGNING_KEY",
    run: 'nix develop -c bun scripts/release/assemble.ts sign "$RUNNER_TEMP/release" --for prerelease',
    if: `${GATE} && github.event_name == 'push' && ${MAIN} && vars.OPENSHRIMP_PUBLISH == 'prerelease' && needs.plan.outputs.skip == 'false'`,
    needs: ["plan", "assemble", "stable-dry-run"],
  },
  {
    file: "stable.yml",
    job: "sign",
    environment: "release",
    secret: "STABLE_SIGNING_KEY",
    run: 'nix develop -c bun scripts/release/assemble.ts sign "$RUNNER_TEMP/stable" --for stable',
    if: `${GATE} && github.event_name == 'workflow_dispatch' && ${MAIN} && vars.OPENSHRIMP_PUBLISH_STABLE == 'stable'`,
    needs: ["promote"],
  },
] as const;

/** The jobs that publish: the write token, no key, one at a time. */
export const PUBLISHING = [
  { file: "release.yml", job: "publish", if: SIGNING[0].if, needs: ["plan", "sign"] },
  { file: "stable.yml", job: "publish", if: SIGNING[1].if, needs: ["promote", "sign"] },
] as const;

/** Where an environment may be named, and which. */
const ENVIRONMENTS: Record<string, string> = {
  "release.yml/sign": "prerelease",
  "stable.yml/sign": "release",
  "website.yml/deploy": "github-pages",
};

/** Where a permission may be `write`. */
const WRITES: Record<string, string[]> = {
  "release.yml/publish": ["contents"],
  "stable.yml/publish": ["contents"],
  "website.yml/deploy": ["id-token", "pages"],
};

/** Where `github.token` may be used (to read releases with gh, and in the publish jobs). */
const TOKEN_JOBS = new Set([
  "release.yml/plan",
  "release.yml/assemble",
  "release.yml/sign",
  "release.yml/publish",
  "promote.yml/promote",
  "stable.yml/sign",
  "stable.yml/publish",
]);

/** `on:` of the release workflows, exactly (descriptions aside). */
const ON: Record<string, Json> = {
  "release.yml": {
    push: { branches: ["main"] },
    pull_request: {
      paths: [
        ".github/workflows/release.yml",
        ".github/workflows/firmware.yml",
        ".github/workflows/promote.yml",
        ".github/workflows/stable.yml",
        "scripts/release/**",
      ],
    },
    workflow_dispatch: null,
  },
  "stable.yml": {
    workflow_dispatch: {
      inputs: {
        prerelease: { type: "string", required: false, default: "" },
        "allow-older": { type: "boolean", required: false, default: false },
      },
    },
  },
  "promote.yml": {
    workflow_call: {
      inputs: {
        prerelease: { type: "string", default: "" },
        "allow-older": { type: "boolean", default: false },
        "dry-run-artifact": { type: "string", default: "" },
        "dry-run-tag": { type: "string", default: "" },
        "dry-run-key": { type: "string", default: "" },
      },
      outputs: Object.fromEntries(
        ["version", "tag", "order", "from", "commit", "dry-run-public"].map((o) => [
          o,
          { value: `\${{ jobs.promote.outputs.${o} }}` },
        ]),
      ),
    },
  },
};

const FORBIDDEN_TRIGGERS = ["pull_request_target", "workflow_run"];

/** Every `${{ … }}` in a text. */
const expressions = (s: string) => [...s.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]!);
/** `secrets` in an expression, any form: `secrets.X`, `secrets['X']`, `toJSON(secrets)`. */
const NAMES_SECRETS = /(^|[^\w.-])secrets\b/;
/** `github.token` in an expression, `github['token']` too. */
const NAMES_TOKEN = /\bgithub\s*(\.\s*token\b|\[\s*['"]token['"]\s*\])/;

function withoutDescriptions(v: Json): Json {
  if (Array.isArray(v)) return v.map(withoutDescriptions);
  if (!isObj(v)) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => k !== "description")
      .map(([k, x]) => [k, withoutDescriptions(x)]),
  );
}

/** Every string in a tree (keys too), with where it is. */
function strings(v: Json, path: string[], out: { path: string[]; s: string }[] = []) {
  if (typeof v === "string") out.push({ path, s: v });
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, [...path, String(i)], out));
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      out.push({ path: [...path, k], s: k });
      strings(x, [...path, k], out);
    }
  return out;
}

const triggers = (on: Json): string[] =>
  typeof on === "string"
    ? [on]
    : Array.isArray(on)
      ? on.map(String)
      : isObj(on)
        ? Object.keys(on)
        : [];

const envName = (e: Json | undefined): string | null =>
  e === undefined || e === null
    ? null
    : typeof e === "string"
      ? e
      : isObj(e)
        ? String(e.name ?? "")
        : "?";

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);
/** `needs: a` is `needs: [a]`. */
const needsOf = (n: Json | undefined): Json => (typeof n === "string" ? [n] : (n ?? []));

/** The problems with a set of workflow files (name → text); none: an empty list. */
export function checkWorkflows(files: Record<string, string>): string[] {
  const problems: string[] = [];
  const say = (where: string, what: string) => problems.push(`${where}: ${what}`);
  const parsed: Record<string, Obj> = {};

  for (const [file, text] of Object.entries(files)) {
    let w: unknown;
    try {
      w = Bun.YAML.parse(text);
    } catch (e) {
      say(file, `does not parse: ${(e as Error).message}`);
      continue;
    }
    if (!isObj(w)) {
      say(file, "is not a workflow");
      continue;
    }
    parsed[file] = w;
    // YAML 1.1 reads a bare `on` as true; GitHub reads it as `on`.
    const on = (w.on ?? (w as Record<string, Json>)["true"]) as Json;

    if (!same(w.permissions, {}))
      say(file, "the workflow's permissions must be {} (each job asks)");
    for (const t of triggers(on))
      if (FORBIDDEN_TRIGGERS.includes(t))
        say(
          file,
          `${t} is not used (it runs with this repository's rights on others' code or runs)`,
        );
    if (isObj(on) && isObj(on.workflow_call) && on.workflow_call.secrets !== undefined)
      say(file, "a called workflow takes no secrets");
    if (file in ON && !same(withoutDescriptions(on), ON[file]))
      say(
        file,
        `on: is not the one pinned in workflow-guard.ts (${JSON.stringify(withoutDescriptions(on))})`,
      );

    const jobs = isObj(w.jobs) ? w.jobs : {};
    // Strings outside any job: no secret, no token (a workflow-level env reaches every job).
    for (const { path, s } of strings(w, [])) {
      if (path[0] === "jobs" && path.length >= 2) continue;
      for (const x of expressions(s)) {
        if (NAMES_SECRETS.test(x))
          say(`${file} ${path.join(".")}`, "a secret outside a signing step");
        if (NAMES_TOKEN.test(x))
          say(`${file} ${path.join(".")}`, "github.token outside the jobs listed");
      }
    }

    for (const [id, raw] of Object.entries(jobs)) {
      const where = `${file} ${id}`;
      const key = `${file}/${id}`;
      if (!isObj(raw)) {
        say(where, "is not a job");
        continue;
      }
      const job = raw;
      const signing = SIGNING.find((k) => k.file === file && k.job === id);
      const publishing = PUBLISHING.find((k) => k.file === file && k.job === id);

      if (job.secrets !== undefined) say(where, "hands secrets on (`secrets:`); no job does");

      const env = envName(job.environment);
      if (env !== null && ENVIRONMENTS[key] !== env)
        say(where, `environment ${env} is not allowed here`);

      const perms = job.permissions;
      if (perms !== undefined && !isObj(perms))
        say(where, `permissions: ${String(perms)} (name each one)`);
      if (isObj(perms)) {
        const writes = Object.entries(perms)
          .filter(([, v]) => v !== "read" && v !== "none")
          .map(([k]) => k)
          .sort();
        const allowed = WRITES[key] ?? [];
        for (const k of writes)
          if (!allowed.includes(k))
            say(where, `permission ${k}: ${String(perms[k])} is not allowed here`);
      }

      // Secrets and the token, wherever they are in the job.
      const steps = Array.isArray(job.steps) ? job.steps : [];
      const signStep = signing
        ? steps.findIndex(
            (s) =>
              isObj(s) &&
              s.name !== undefined &&
              JSON.stringify(s).includes(`secrets.${signing.secret}`),
          )
        : -1;
      for (const { path, s } of strings(job, [])) {
        const inSignStep = signing && path[0] === "steps" && Number(path[1]) === signStep;
        for (const x of expressions(s)) {
          if (NAMES_SECRETS.test(x)) {
            const exact =
              inSignStep &&
              path.join(".") === `steps.${signStep}.env.OPENSHRIMP_SIGNING_SEED` &&
              s === `\${{ secrets.${signing.secret} }}`;
            if (!exact) say(`${where} ${path.join(".")}`, "a secret outside its signing step");
          }
          if (NAMES_TOKEN.test(x) && (!TOKEN_JOBS.has(key) || inSignStep))
            say(`${where} ${path.join(".")}`, "github.token is not allowed here");
        }
      }

      for (const [i, s] of steps.entries()) {
        if (!isObj(s)) continue;
        if (typeof s.uses === "string" && s.uses.startsWith("actions/checkout@")) {
          const w2 = isObj(s.with) ? s.with : {};
          if (w2["persist-credentials"] !== false)
            say(`${where} step ${i}`, "a checkout must not persist credentials");
        }
        if (typeof s.run === "string")
          for (const x of expressions(s.run))
            if (/\b(inputs|github\.event|github\.head_ref)\b/.test(x))
              say(`${where} step ${i}`, `${x.trim()} in a run line (pass it through env:)`);
      }

      if (signing) {
        if (job.if !== signing.if) say(where, `if: is not the gate pinned (${String(job.if)})`);
        if (env !== signing.environment)
          say(where, `must run in environment ${signing.environment}`);
        if (!same(perms, { contents: "read" }))
          say(where, "permissions must be exactly contents: read");
        if (job.concurrency !== undefined)
          say(where, "a signing job takes no group (it may wait for an approval)");
        if (!same(needsOf(job.needs), [...signing.needs]))
          say(where, `needs must be ${signing.needs.join(", ")}`);
        if (signStep < 0) say(where, "has no signing step");
        else {
          const s = steps[signStep] as Obj;
          if (!same(Object.keys(s).sort(), ["env", "name", "run"]))
            say(where, "the signing step holds name, env and run only");
          if (!same(s.env, { OPENSHRIMP_SIGNING_SEED: `\${{ secrets.${signing.secret} }}` }))
            say(where, "the signing step's env is the seed only");
          if (s.run !== signing.run) say(where, `the signing step runs ${signing.run}`);
          const after = steps.slice(signStep).filter((x) => isObj(x) && x.uses !== undefined);
          if (after.length) say(where, "an action runs after the seed was there");
        }
      }

      if (publishing) {
        if (job.if !== publishing.if) say(where, `if: is not the gate pinned (${String(job.if)})`);
        if (env !== null) say(where, "a publishing job names no environment (it holds no key)");
        if (!same(perms, { contents: "write" }))
          say(where, "permissions must be exactly contents: write");
        if (!isObj(job.concurrency) || job.concurrency.group !== "release-publish")
          say(where, "every publishing job is in the group release-publish");
        if (!same(needsOf(job.needs), [...publishing.needs]))
          say(where, `needs must be ${publishing.needs.join(", ")}`);
      }
    }
  }

  for (const k of [...SIGNING, ...PUBLISHING]) {
    const jobs = parsed[k.file]?.jobs;
    if (!isObj(jobs) || !isObj(jobs[k.job])) say(`${k.file} ${k.job}`, "is missing");
  }
  for (const [file, uses] of [
    ["release.yml", "stable-dry-run"],
    ["stable.yml", "promote"],
  ] as const) {
    const jobs = parsed[file]?.jobs;
    if (!isObj(jobs) || !isObj(jobs[uses]) || jobs[uses].uses !== "./.github/workflows/promote.yml")
      say(`${file} ${uses}`, "must call promote.yml");
  }
  return problems;
}

export const WORKFLOWS_DIR = join(import.meta.dir, "../../.github/workflows");

/** Every workflow file, by name: all of .github/workflows/*.yml and *.yaml. */
export function readWorkflows(dir = WORKFLOWS_DIR): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((n) => /\.ya?ml$/.test(n))
      .sort()
      .map((n) => [n, readFileSync(join(dir, n), "utf8")]),
  );
}

if (import.meta.main) {
  const problems = checkWorkflows(readWorkflows());
  if (problems.length) {
    console.error(
      `The workflows hold the release keys as they must not:\n  ${problems.join("\n  ")}`,
    );
    process.exit(1);
  }
  console.error("The workflows hold the release keys as releases.md says.");
}
