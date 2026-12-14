// Part of the gate: every `uses:` in .github/ names an action by its full commit SHA, with the
// version it is as a comment (`uses: owner/repo@<40 hex> # v4.4.0`). A tag or a branch can be
// moved to other code; a SHA cannot. Local actions (`./…`) are ours and pass; a Docker image must
// be pinned by its digest. Dependabot (.github/dependabot.yml) keeps the pins fresh.
// Run: bun scripts/check-actions.ts [dir]   (default: the repo's .github)
// See docs/agents/releases.md, "Guardrails".
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const dir = process.argv[2] ?? join(root, ".github");

function yamlFiles(d: string): string[] {
  return readdirSync(d).flatMap((name) => {
    const p = join(d, name);
    if (statSync(p).isDirectory()) return yamlFiles(p);
    return /\.ya?ml$/.test(name) ? [p] : [];
  });
}

/** The problems with one `uses:` value (with its comment), or none. */
function problem(value: string): string | undefined {
  const [ref = "", comment] = value.split(/\s+#\s*/, 2);
  const target = ref.replace(/^["']|["']$/g, "");
  if (target.startsWith("./")) return undefined;
  if (target.startsWith("docker://")) {
    return /@sha256:[0-9a-f]{64}$/.test(target) ? undefined : "a Docker image without its digest";
  }
  if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(target)) {
    return "not pinned by a full commit SHA";
  }
  if (!comment?.trim()) return "no `# <version>` comment after the SHA";
  return undefined;
}

let files: string[] = [];
try {
  files = yamlFiles(dir);
} catch {
  console.log(`check-actions: no ${dir}`);
}
const bad: string[] = [];
let count = 0;
for (const file of files) {
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      const m = /^\s*(?:-\s+)?uses:\s*(.+?)\s*$/.exec(line);
      if (!m?.[1]) return;
      count++;
      const why = problem(m[1]);
      if (why) bad.push(`${relative(root, file)}:${i + 1}: ${m[1]}: ${why}`);
    });
}
if (bad.length > 0) {
  console.error(`check-actions: ${bad.length} action(s) not pinned:\n  ${bad.join("\n  ")}`);
  console.error(
    "Pin each by its full commit SHA with the version as a comment: owner/repo@<sha> # vX.Y.Z",
  );
  process.exit(1);
}
console.log(`check-actions: ${count} uses: line(s), all pinned by SHA`);
