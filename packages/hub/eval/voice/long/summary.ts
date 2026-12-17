/**
 * Spike #295: the tables from bench.ts's results.
 *
 *   bun packages/hub/eval/voice/long/summary.ts <out dir>   (reads <method>.jsonl)
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Row {
  method: string;
  id: string;
  lang: "de" | "en";
  target: number;
  seconds: number;
  pauses: boolean;
  noise: boolean;
  human: boolean;
  refWords: number;
  errors: number;
  afterMs: number;
  cpuMs: number;
  peakMb: number;
  load?: boolean;
  loadMs?: number;
  which: string;
}

const dir = process.argv[2]!;
const METHODS = ["one", "vad", "win", "kroko", "nemo"];
const rows: Row[] = [];
const loads: Record<string, Row> = {};
for (const m of METHODS) {
  const f = join(dir, `${m}.jsonl`);
  if (!existsSync(f)) continue;
  for (const l of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l) as Row;
    if (r.load) loads[m] = r;
    else rows.push(r);
  }
}
const wer = (rs: Row[]) =>
  rs.length
    ? `${((100 * rs.reduce((s, r) => s + r.errors, 0)) / rs.reduce((s, r) => s + r.refWords, 0)).toFixed(1)}`
    : "–";
const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]! : NaN;
};
const after = (rs: Row[]) => {
  const xs = rs.map((r) => Math.max(0, r.afterMs) / 1000);
  return rs.length ? `${q(xs, 0.5).toFixed(1)} / ${Math.max(...xs).toFixed(1)}` : "–";
};
const cpu = (rs: Row[]) => {
  const s = rs.reduce((a, r) => a + r.cpuMs, 0) / rs.reduce((a, r) => a + r.seconds, 0) / 1000;
  return rs.length ? s.toFixed(2) : "–";
};
const peak = (rs: Row[]) =>
  rs.length ? `${(Math.max(...rs.map((r) => r.peakMb)) / 1000).toFixed(1)}` : "–";
const by = (f: (r: Row) => boolean, m: string) => rows.filter((r) => r.method === m && f(r));

const synth = (r: Row) => !r.human;
console.log(
  "## Synthetic (piper, 2 voices × de/en, pauses and none, quiet and noisy): word errors % | wait after the press s (median / max) | CPU s per s of audio | peak GB\n",
);
console.log(`| length | ${METHODS.map((m) => m).join(" | ")} |`);
console.log(`|---|${METHODS.map(() => "---").join("|")}|`);
for (const t of [10, 25, 45, 90, 180]) {
  const cells = METHODS.map((m) => {
    const rs = by((r) => synth(r) && r.target === t, m);
    return `${wer(rs)} % · ${after(rs)} s · ${cpu(rs)} · ${peak(rs)} GB`;
  });
  console.log(`| ${t} s | ${cells.join(" | ")} |`);
}
console.log("\n## Word errors % by condition (all lengths)\n");
const conds: [string, (r: Row) => boolean][] = [
  ["de, pauses, quiet", (r) => synth(r) && r.lang === "de" && r.pauses && !r.noise],
  ["de, no pauses, quiet", (r) => synth(r) && r.lang === "de" && !r.pauses && !r.noise],
  ["de, pauses, noisy", (r) => synth(r) && r.lang === "de" && r.pauses && r.noise],
  ["de, no pauses, noisy", (r) => synth(r) && r.lang === "de" && !r.pauses && r.noise],
  ["en, pauses, quiet", (r) => synth(r) && r.lang === "en" && r.pauses && !r.noise],
  ["en, no pauses, quiet", (r) => synth(r) && r.lang === "en" && !r.pauses && !r.noise],
  ["en, pauses, noisy", (r) => synth(r) && r.lang === "en" && r.pauses && r.noise],
  ["en, no pauses, noisy", (r) => synth(r) && r.lang === "en" && !r.pauses && r.noise],
  ["human de (MLS, LibriVox)", (r) => r.human && r.lang === "de"],
  ["human en (LibriSpeech, LibriVox)", (r) => r.human && r.lang === "en"],
];
console.log(`| condition | ${METHODS.join(" | ")} |`);
console.log(`|---|${METHODS.map(() => "---").join("|")}|`);
for (const [name, f] of conds)
  console.log(`| ${name} | ${METHODS.map((m) => wer(by(f, m))).join(" | ")} |`);
console.log("\n## Human readings: wait after the press s (median / max) by length\n");
console.log(`| length | ${METHODS.join(" | ")} |`);
console.log(`|---|${METHODS.map(() => "---").join("|")}|`);
for (const t of [10, 25, 45, 90])
  console.log(
    `| ${t} s | ${METHODS.map((m) => `${wer(by((r) => r.human && r.target === t, m))} % · ${after(by((r) => r.human && r.target === t, m))}`).join(" | ")} |`,
  );
console.log("\n## Loaded (before any clip)\n");
for (const m of METHODS)
  if (loads[m])
    console.log(
      `- ${m}: ${(loads[m].peakMb / 1000).toFixed(2)} GB, ${(loads[m].loadMs! / 1000).toFixed(1)} s`,
    );
console.log("\n## Language picked wrong\n");
for (const m of METHODS) {
  const wrong = rows.filter(
    (r) => r.method === m && (r.lang === "de") !== (r.which === "german" || r.which === "de"),
  );
  console.log(
    `- ${m}: ${wrong.length} of ${rows.filter((r) => r.method === m).length}${wrong.length ? ` (${wrong.map((r) => r.id).join(", ")})` : ""}`,
  );
}
