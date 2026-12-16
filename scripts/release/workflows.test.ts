import { describe, expect, test } from "bun:test";
import { checkWorkflows, readWorkflows } from "./workflow-guard";

// How the workflows hold the release keys (docs/agents/releases.md, "The gate"), checked by
// workflow-guard.ts on every file in .github/workflows/; here on the files as they are, and on
// mutations of them that each loosen one thing and must each fail.

const real = readWorkflows();

test("both release builds and reproducibility checks run, with separate artifacts and digests", () => {
  const firmware = Bun.YAML.parse(real["firmware.yml"]!) as {
    on: { workflow_call: { outputs: Record<string, { value: string }> } };
    jobs: Record<
      "build" | "repro",
      { strategy: { matrix: { board: string[] } }; outputs: Record<string, string> }
    >;
  };
  const release = Bun.YAML.parse(real["release.yml"]!) as {
    jobs: {
      assemble: {
        env: Record<string, string>;
        steps: { with?: { name?: string; path?: string } }[];
      };
    };
  };
  const boards = ["c6", "s3"];
  const { build, repro } = firmware.jobs;
  expect(build.strategy.matrix.board).toEqual(boards);
  expect(repro.strategy.matrix.board).toEqual(boards);
  const { assemble } = release.jobs;
  for (const board of boards) {
    const output = "sha256_" + board;
    expect(build.outputs[output]).toBe("${{ steps.image.outputs." + output + " }}");
    expect(firmware.on.workflow_call.outputs[output]?.value).toBe(
      "${{ jobs.build.outputs." + output + " }}",
    );
    expect(assemble.env[board.toUpperCase() + "_SHA256"]).toBe(
      "${{ needs.firmware.outputs." + output + " }}",
    );
    expect(assemble.steps.map((s) => s.with)).toContainEqual({
      name: "firmware-" + board + "-amoled-2.16",
      path: "${{ runner.temp }}/" + board,
    });
  }
});

/** `text` with `from` replaced by `to`; `from` must be there exactly once (or first after `after`). */
function swap(text: string, from: string, to: string, after = ""): string {
  const start = after ? text.indexOf(after) : 0;
  if (start < 0) throw new Error(`no ${after}`);
  const at = text.indexOf(from, start);
  if (at < 0) throw new Error(`no ${from} after ${after || "the start"}`);
  if (!after && text.indexOf(from, at + 1) >= 0) throw new Error(`${from} is there more than once`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

type Mutation = {
  name: string;
  /** The files it changes or adds (name → new text). */
  change: (f: Record<string, string>) => Record<string, string>;
  /** A part of the problem it must raise. */
  says: string;
};

const RELEASE_PUBLISH = "\n  publish:\n";
const RELEASE_SIGN = "\n  sign:\n";
const FIRMWARE_STEP =
  "    steps:\n      - run: echo leak\n        env:\n          K: ${{ secrets.PRERELEASE_SIGNING_KEY }}\n";

const NEW_FILE = (
  on: string,
  job = "    runs-on: ubuntu-latest\n    steps:\n      - run: true\n",
) => `name: new\non:\n${on}\npermissions: {}\njobs:\n  x:\n${job}`;

const MUTATIONS: Mutation[] = [
  // The security review's three (#280).
  {
    name: "M1: the pre-release publish also runs by hand",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "needs.plan.outputs.skip == 'false'",
        "needs.plan.outputs.skip == 'false' || github.event_name == 'workflow_dispatch'",
        RELEASE_PUBLISH,
      ),
    }),
    says: "release.yml publish: if: is not the gate pinned",
  },
  {
    name: "M1, on the signing job",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "needs.plan.outputs.skip == 'false'",
        "needs.plan.outputs.skip == 'false' || github.event_name == 'workflow_dispatch'",
        RELEASE_SIGN,
      ),
    }),
    says: "release.yml sign: if: is not the gate pinned",
  },
  {
    name: "M2: the pre-release publish without the push condition",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "github.event_name == 'push' &&\n",
        "",
        RELEASE_PUBLISH,
      ),
    }),
    says: "release.yml publish: if: is not the gate pinned",
  },
  {
    name: "M3: secrets: inherit to firmware.yml, which reads the pre-release key",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    uses: ./.github/workflows/firmware.yml\n",
        "    uses: ./.github/workflows/firmware.yml\n    secrets: inherit\n",
      ),
      "firmware.yml": swap(f["firmware.yml"]!, "    steps:\n", FIRMWARE_STEP, "\n  build:\n"),
    }),
    says: "release.yml firmware: hands secrets on",
  },
  {
    name: "M3, the half in firmware.yml alone",
    change: (f) => ({
      "firmware.yml": swap(f["firmware.yml"]!, "    steps:\n", FIRMWARE_STEP, "\n  build:\n"),
    }),
    says: "firmware.yml build steps.0.env.K: a secret outside its signing step",
  },
  // Mine.
  {
    name: "the stable gate loses its variable",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        " &&\n      vars.OPENSHRIMP_PUBLISH_STABLE == 'stable'",
        "",
        "\n  sign:\n",
      ),
    }),
    says: "stable.yml sign: if: is not the gate pinned",
  },
  {
    name: "the stable publish runs from any branch",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      github.ref == 'refs/heads/main' &&\n",
        "",
        "\n  publish:\n",
      ),
    }),
    says: "stable.yml publish: if: is not the gate pinned",
  },
  {
    name: "a release environment on another job",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    environment: release\n",
        "\n  assemble:\n",
      ),
    }),
    says: "release.yml assemble: environment release is not allowed here",
  },
  {
    name: "a release environment, as an object, in a workflow not listed",
    change: (f) => ({
      "firmware.yml": swap(
        f["firmware.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    environment:\n      name: prerelease\n",
        "\n  build:\n",
      ),
    }),
    says: "firmware.yml build: environment prerelease is not allowed here",
  },
  {
    name: "the publish job takes the environment (and so the key) back",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    environment: prerelease\n",
        RELEASE_PUBLISH,
      ),
    }),
    says: "release.yml publish: environment prerelease is not allowed here",
  },
  {
    name: "contents: write on a job that builds",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "      contents: read\n",
        "      contents: write\n",
        "\n  assemble:\n",
      ),
    }),
    says: "release.yml assemble: permission contents: write is not allowed here",
  },
  {
    name: "contents: write on the signing job",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      contents: read\n",
        "      contents: write\n",
        "\n  sign:\n",
      ),
    }),
    says: "stable.yml sign: permission contents: write is not allowed here",
  },
  {
    name: "write-all on a job",
    change: (f) => ({
      "ci.yml": swap(
        f["ci.yml"]!,
        "    permissions:\n      contents: read\n",
        "    permissions: write-all\n",
        "\n  check:\n",
      ),
    }),
    says: "ci.yml check: permissions: write-all",
  },
  {
    name: "the workflow's own permissions widened",
    change: (f) => ({
      "ci.yml": swap(f["ci.yml"]!, "permissions: {}\n", "permissions: read-all\n"),
    }),
    says: "ci.yml: the workflow's permissions must be {}",
  },
  {
    name: "a new workflow on pull_request_target",
    change: () => ({ "new.yml": NEW_FILE("  pull_request_target:") }),
    says: "new.yml: pull_request_target is not used",
  },
  {
    name: "a new workflow on pull_request_target, the short form",
    change: () => ({
      "new.yaml": "name: new\non: pull_request_target\npermissions: {}\njobs: {}\n",
    }),
    says: "new.yaml: pull_request_target is not used",
  },
  {
    name: "a new workflow on workflow_run",
    change: () => ({ "new.yml": NEW_FILE("  workflow_run:\n    workflows: [release]") }),
    says: "new.yml: workflow_run is not used",
  },
  {
    name: "a new workflow that reads the stable key",
    change: () => ({
      "new.yml": NEW_FILE(
        "  push:",
        "    runs-on: ubuntu-latest\n    steps:\n      - run: sign\n        env:\n          OPENSHRIMP_SIGNING_SEED: ${{ secrets.STABLE_SIGNING_KEY }}\n",
      ),
    }),
    says: "new.yml x steps.0.env.OPENSHRIMP_SIGNING_SEED: a secret outside its signing step",
  },
  {
    name: "all the secrets at once, as JSON, at the top of a workflow",
    change: (f) => ({
      "ci.yml": swap(
        f["ci.yml"]!,
        "permissions: {}\n",
        "permissions: {}\nenv:\n  ALL: ${{ toJSON(secrets) }}\n",
      ),
    }),
    says: "ci.yml env.ALL: a secret outside a signing step",
  },
  {
    name: "the seed also in the step after signing",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "        id: signatures\n",
        "        id: signatures\n        env:\n          AGAIN: ${{ secrets.PRERELEASE_SIGNING_KEY }}\n",
        RELEASE_SIGN,
      ),
    }),
    says: "a secret outside its signing step",
  },
  {
    name: "the seed for the whole signing job",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "    env:\n",
        "    env:\n      SEED: ${{ secrets.STABLE_SIGNING_KEY }}\n",
        "\n  sign:\n",
      ),
    }),
    says: "stable.yml sign env.SEED: a secret outside its signing step",
  },
  {
    name: "secrets.GITHUB_TOKEN instead of github.token",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "${{ github.token }}",
        "${{ secrets.GITHUB_TOKEN }}",
        "\n  plan:\n",
      ),
    }),
    says: "a secret outside its signing step",
  },
  {
    name: "github.token in a job not listed",
    change: (f) => ({
      "ci.yml": swap(
        f["ci.yml"]!,
        "    permissions:\n      contents: read\n",
        "    permissions:\n      contents: read\n    env:\n      GH_TOKEN: ${{ github.token }}\n",
        "\n  check:\n",
      ),
    }),
    says: "ci.yml check env.GH_TOKEN: github.token is not allowed here",
  },
  {
    name: "github.token in the signing step",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "          OPENSHRIMP_SIGNING_SEED: ${{ secrets.PRERELEASE_SIGNING_KEY }}\n",
        "          OPENSHRIMP_SIGNING_SEED: ${{ secrets.PRERELEASE_SIGNING_KEY }}\n          GH_TOKEN: ${{ github.token }}\n",
      ),
    }),
    says: "github.token is not allowed here",
  },
  {
    name: "an action after the seed was there",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "      - name: Verify with the keys the hub trusts, hand on the signatures\n",
        "      - uses: actions/cache@0000000000000000000000000000000000000000 # v4\n        with:\n          path: x\n          key: x\n      - name: Verify with the keys the hub trusts, hand on the signatures\n",
      ),
    }),
    says: "release.yml sign: an action runs after the seed was there",
  },
  {
    name: "the signing step signs for the other channel",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        '"$RUNNER_TEMP/release" --for prerelease\n',
        '"$RUNNER_TEMP/release" --for stable\n',
      ),
    }),
    says: "release.yml sign: the signing step runs",
  },
  {
    name: "the signing step runs another shell",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      - name: Sign with the stable key\n",
        "      - name: Sign with the stable key\n        shell: python\n",
      ),
    }),
    says: "stable.yml sign: the signing step holds name, env and run only",
  },
  {
    name: "the signing job waits for its approval inside the publish group",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "    environment: release\n",
        "    environment: release\n    concurrency:\n      group: release-publish\n",
      ),
    }),
    says: "stable.yml sign: a signing job takes no group",
  },
  {
    name: "a publish job outside the shared group",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      group: release-publish\n",
        "      group: stable-publish\n",
        "\n  publish:\n",
      ),
    }),
    says: "stable.yml publish: every publishing job is in the group release-publish",
  },
  {
    name: "the pre-release signing job no longer waits for the stable dry run",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    needs: [plan, assemble, stable-dry-run]\n",
        "    needs: [plan, assemble]\n",
        RELEASE_SIGN,
      ),
    }),
    says: "release.yml sign: needs must be plan, assemble, stable-dry-run",
  },
  {
    name: "the stable flow also on push",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "on:\n  workflow_dispatch:\n",
        "on:\n  push:\n  workflow_dispatch:\n",
      ),
    }),
    says: "stable.yml: on: is not the one pinned",
  },
  {
    name: "release.yml on every branch's push",
    change: (f) => ({
      "release.yml": swap(f["release.yml"]!, "  push:\n    branches: [main]\n", "  push:\n"),
    }),
    says: "release.yml: on: is not the one pinned",
  },
  {
    name: "promote.yml takes secrets",
    change: (f) => ({
      "promote.yml": swap(
        f["promote.yml"]!,
        "    outputs:\n      version:\n",
        "    secrets:\n      key:\n        required: false\n    outputs:\n      version:\n",
      ),
    }),
    says: "promote.yml: a called workflow takes no secrets",
  },
  {
    name: "an input straight into a run line",
    change: (f) => ({
      "promote.yml": swap(
        f["promote.yml"]!,
        'from="${CHOSEN:-$NEWEST_PRERELEASE}"',
        'from="${{ inputs.prerelease }}"',
      ),
    }),
    says: "inputs.prerelease in a run line",
  },
  {
    name: "a checkout that keeps its credentials",
    change: (f) => ({
      "ci.yml": swap(
        f["ci.yml"]!,
        "          persist-credentials: false\n",
        "          persist-credentials: true\n",
        "\n  check:\n",
      ),
    }),
    says: "ci.yml check step 0: a checkout must not persist credentials",
  },
  {
    name: "the signing job is renamed away",
    change: (f) => ({ "stable.yml": swap(f["stable.yml"]!, "\n  sign:\n", "\n  sign-it:\n") }),
    says: "stable.yml sign: is missing",
  },
  // The second review of #280.
  {
    name: "a workflow called from another repository",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    uses: ./.github/workflows/firmware.yml\n",
        "    uses: someone/repo/.github/workflows/x.yml@0000000000000000000000000000000000000000\n",
      ),
    }),
    says: "release.yml firmware: uses: someone/repo/.github/workflows/x.yml",
  },
  {
    name: "the signing job in a container",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    environment: prerelease\n",
        "    environment: prerelease\n    container: node:20\n",
      ),
    }),
    says: "release.yml sign: holds container",
  },
  {
    name: "the publishing job's own shell",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      cancel-in-progress: false\n",
        "      cancel-in-progress: false\n    defaults:\n      run:\n        shell: python {0}\n",
        "\n  publish:\n",
      ),
    }),
    says: "stable.yml publish: holds defaults",
  },
  {
    name: "a publishing job that may fail and still count",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    continue-on-error: true\n",
        RELEASE_PUBLISH,
      ),
    }),
    says: "release.yml publish: holds continue-on-error",
  },
  {
    name: "services beside the signing job",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "    environment: release\n",
        "    environment: release\n    services:\n      x:\n        image: redis\n",
      ),
    }),
    says: "stable.yml sign: holds services",
  },
  {
    name: "a matrix on the signing job",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    environment: prerelease\n",
        "    environment: prerelease\n    strategy:\n      matrix:\n        n: [1, 2]\n",
      ),
    }),
    says: "release.yml sign: holds strategy",
  },
  {
    name: "a key of a build job the release workflows do not use",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    container: node:20\n",
        "\n  assemble:\n",
      ),
    }),
    says: "release.yml assemble: container: is not a key the release workflows' jobs use",
  },
  {
    name: "the signing job on a self-hosted runner",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: self-hosted\n",
        "\n  sign:\n",
      ),
    }),
    says: "stable.yml sign: runs-on must be ubuntu-latest",
  },
  {
    name: "a check of the signing job that may fail",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "      - name: The artifact is this run's, and it comes next\n",
        "      - name: The artifact is this run's, and it comes next\n        continue-on-error: true\n",
      ),
    }),
    says: "release.yml sign step 4: holds continue-on-error",
  },
  {
    name: "a check of the publishing job skipped",
    change: (f) => ({
      "stable.yml": swap(
        f["stable.yml"]!,
        "      - name: Still the release that comes next, and no release or draft has its tag\n",
        "      - name: Still the release that comes next, and no release or draft has its tag\n        if: false\n",
      ),
    }),
    says: "stable.yml publish step 4: if: false",
  },
  {
    name: "the gate given twice (the parser keeps the last)",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "    environment: prerelease\n",
        "    environment: prerelease\n    if: true\n",
      ),
    }),
    says: ": if is given twice",
  },
  {
    name: "a key given twice in a workflow outside the release ones",
    change: (f) => ({
      "ci.yml": swap(
        f["ci.yml"]!,
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    runs-on: self-hosted\n",
        "\n  check:\n",
      ),
    }),
    says: "runs-on is given twice",
  },
  {
    name: "the signatures for the whole publishing job (printed in every step's log)",
    change: (f) => ({
      "release.yml": swap(
        f["release.yml"]!,
        "      TAG: ${{ needs.plan.outputs.tag }}\n",
        "      TAG: ${{ needs.plan.outputs.tag }}\n      SIGNATURES: ${{ needs.sign.outputs.signatures }}\n",
        RELEASE_PUBLISH,
      ),
    }),
    says: "release.yml publish: the signatures reach one step only",
  },
  {
    name: "the release workflows' shell changed",
    change: (f) => ({
      "promote.yml": swap(
        f["promote.yml"]!,
        "defaults:\n  run:\n    shell: bash\n",
        "defaults:\n  run:\n    shell: sh\n",
      ),
    }),
    says: "promote.yml: defaults: must be run: shell: bash",
  },
];

describe("the workflows hold the release keys as releases.md says", () => {
  test("every workflow file, as it is, passes", () => {
    for (const name of ["release.yml", "stable.yml", "promote.yml", "firmware.yml", "ci.yml"])
      expect(Object.keys(real)).toContain(name);
    expect(checkWorkflows(real)).toEqual([]);
  });

  test.each(MUTATIONS.map((m) => [m.name, m] as const))("refused: %s", (_, m) => {
    const changed = m.change(real);
    for (const [name, text] of Object.entries(changed)) expect(text).not.toBe(real[name]);
    const problems = checkWorkflows({ ...real, ...changed });
    expect(problems.join("\n")).toContain(m.says);
  });
});
