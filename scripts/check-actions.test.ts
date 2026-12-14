import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFile } from "./check-actions";

const SHA = "11d5960a326750d5838078e36cf38b85af677262";
const dir = mkdtempSync(join(tmpdir(), "check-actions-"));
let n = 0;
function check(yaml: string) {
  const file = join(dir, `w${n++}.yml`);
  writeFileSync(file, yaml);
  return checkFile(file);
}

test("finds an unpinned action in every YAML style", () => {
  for (const line of [
    "      - {uses: actions/checkout@v4}",
    "      - uses : actions/setup-node@v4",
    '      - "uses": actions/cache@v4',
    "      - uses: actions/checkout@v4",
    "      - name: x\n        uses: 'actions/checkout@main'",
  ]) {
    const r = check(`jobs:\n  a:\n    steps:\n${line}\n`);
    expect(r.count).toBe(1);
    expect(r.bad.join()).toContain("not pinned by a full commit SHA");
  }
});

test("a composite action's steps are checked too", () => {
  const r = check(`runs:\n  using: composite\n  steps:\n    - uses: actions/cache@v4\n`);
  expect(r.bad).toHaveLength(1);
});

test("a pinned action needs its version comment, on every line that names it", () => {
  expect(check(`steps:\n  - uses: actions/checkout@${SHA} # v4.4.0\n`).bad).toEqual([]);
  expect(check(`steps:\n  - {uses: actions/checkout@${SHA}} # v4.4.0\n`).bad).toEqual([]);
  expect(check(`steps:\n  - uses: actions/checkout@${SHA}\n`).bad.join()).toContain(
    "no `# <version>`",
  );
  expect(
    check(`a:\n  - uses: actions/checkout@${SHA} # v4.4.0\nb:\n  - uses: actions/checkout@${SHA}\n`)
      .bad,
  ).toHaveLength(2);
});

test("local actions pass; Docker images need a digest", () => {
  expect(check(`steps:\n  - uses: ./.github/actions/x\n`).bad).toEqual([]);
  expect(check(`steps:\n  - uses: docker://alpine:3\n`).bad.join()).toContain("digest");
  expect(check(`steps:\n  - uses: docker://alpine@sha256:${"a".repeat(64)} # 3.21\n`).bad).toEqual(
    [],
  );
});

test("a file that does not parse fails", () => {
  expect(check(`steps: [\n`).bad.join()).toContain("does not parse");
});
