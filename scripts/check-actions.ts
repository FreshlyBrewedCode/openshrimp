// Part of the gate: every action a workflow or a composite action of ours uses is pinned by its
// full commit SHA, with the version it is as a comment (`uses: owner/repo@<40 hex> # v4.4.0`).
// A tag or a branch can be moved to other code; a SHA cannot. Local actions (`./…`) are ours and
// pass; a Docker image must be pinned by its digest. Dependabot (.github/dependabot.yml) keeps the
// pins fresh. See docs/agents/releases.md, "Guardrails".
//
// Two passes per file:
// 1. the YAML is parsed (Bun.YAML) and every `uses` value is checked wherever it sits, in any
//    style the parser accepts (block, flow `{uses: …}`, quoted keys, `uses :`);
// 2. comments are not in the parsed tree, so each pinned value is then looked up in the file's
//    text: every line that holds it must carry a `# <version>` comment after it, and a value
//    that is on no line by itself (split over lines) fails too.
//
// Run: bun scripts/check-actions.ts [file or dir …]   (default: .github and every action.yml in
// the repo outside node_modules, target and .git)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const SKIP = new Set(["node_modules", "target", ".git", "dist", ".embuild"]);

const isYaml = (name: string) => /\.ya?ml$/.test(name);
const isAction = (name: string) => name === "action.yml" || name === "action.yaml";

/** YAML files under `dir`: all of them (`all`), or only action.yml / action.yaml. */
function walk(dir: string, all: boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (SKIP.has(e.name)) return [];
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p, all || e.name === ".github");
    return (all ? isYaml(e.name) : isAction(e.name)) ? [p] : [];
  });
}

/** Every `uses` value in a parsed YAML tree, wherever it sits. */
function usesValues(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) for (const item of node) usesValues(item, out);
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "uses") out.push(value);
      usesValues(value, out);
    }
  }
  return out;
}

/** Why a `uses` value is not pinned, or undefined when it is (the comment is checked apart). */
function problem(value: unknown): string | undefined {
  if (typeof value !== "string") return `not a string: ${JSON.stringify(value)}`;
  if (value.startsWith("./")) return undefined;
  if (value.startsWith("docker://")) {
    return /@sha256:[0-9a-f]{64}$/.test(value) ? undefined : "a Docker image without its digest";
  }
  if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(value)) return "not pinned by a full commit SHA";
  return undefined;
}

/** Whether every line that holds `value` has a `# <something>` comment after it. */
function commented(text: string, value: string): "yes" | "no" | "nowhere" {
  const lines = text.split("\n").filter((l) => l.includes(value));
  if (lines.length === 0) return "nowhere";
  return lines.every((l) => /#\s*\S/.test(l.slice(l.indexOf(value) + value.length))) ? "yes" : "no";
}

export function checkFile(file: string): { count: number; bad: string[] } {
  const text = readFileSync(file, "utf8");
  let tree: unknown;
  try {
    tree = Bun.YAML.parse(text);
  } catch (e) {
    return { count: 0, bad: [`does not parse as YAML: ${(e as Error).message}`] };
  }
  const values = usesValues(tree);
  const bad: string[] = [];
  for (const value of values) {
    const why = problem(value);
    if (why) {
      bad.push(`${String(value)}: ${why}`);
      continue;
    }
    const v = value as string;
    if (v.startsWith("./")) continue;
    const c = commented(text, v);
    if (c === "no") bad.push(`${v}: no \`# <version>\` comment after the SHA`);
    if (c === "nowhere")
      bad.push(`${v}: not on one line, so its version comment cannot be checked`);
  }
  return { count: values.length, bad };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const files = (args.length > 0 ? args : [join(root, ".github"), root]).flatMap((a, i) => {
    if (statSync(a).isFile()) return [a];
    return args.length > 0 || i === 0 ? walk(a, true) : walk(a, false);
  });
  const unique = [...new Set(files)];
  const bad: string[] = [];
  let count = 0;
  for (const file of unique) {
    const r = checkFile(file);
    count += r.count;
    for (const b of r.bad) bad.push(`${relative(root, file) || basename(file)}: ${b}`);
  }
  if (bad.length > 0) {
    console.error(`check-actions: ${bad.length} action(s) not pinned:\n  ${bad.join("\n  ")}`);
    console.error(
      "Pin each by its full commit SHA with the version as a comment: owner/repo@<sha> # vX.Y.Z",
    );
    process.exit(1);
  }
  console.log(`check-actions: ${count} uses in ${unique.length} file(s), all pinned by SHA`);
}
