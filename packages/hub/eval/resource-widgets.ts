// Rebuild the two synthetic desk views in docs/design/builds with the device renderer.
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createState, reduce, sceneOf } from "@openshrimp/os";
import { ResourceSchema } from "@openshrimp/schema";
import { compile } from "../src/compile.ts";
import { resourceWidget } from "../src/resource-displays.ts";

const root = join(import.meta.dir, "../../..");
const now = Date.parse("2030-07-12T08:17:20Z");
const scenes = [
  {
    kind: "list",
    rows: ["Swimsuit", "Goggles", "Towel", "Water bottle"].map((text, i) => ({
      rowId: randomUUID(),
      text,
      done: i === 1,
    })),
  },
  { kind: "countdown", deadline: "2030-07-12T08:30:00Z", status: "running" },
].map((data) => {
  const source = ResourceSchema.parse({
    resourceId: randomUUID(),
    generation: randomUUID(),
    revision: 1,
    ...data,
  });
  if (source.kind === "retired") throw new Error("expected a live source");
  const drawing = compile(resourceWidget(source), {});
  const scene = sceneOf(
    reduce(createState(), { type: "add", widget: "live", status: drawing.status }, now),
  );
  return {
    at: 0,
    now,
    scene,
    panes: scene.panes,
    defines: { live: { t: "define", id: "live", rev: 0, ...drawing } },
  };
});
const fixture = join(root, "crates/shrimp-core/tests/fixtures/pages-shared.json");
writeFileSync(fixture, JSON.stringify({ scenes }), { flag: "wx" });
try {
  const run = Bun.spawnSync(
    ["cargo", "run", "-p", "shrimp-render", "--", "pages-shared", "--out", "docs/design/builds"],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  if (run.exitCode !== 0) throw new Error("could not render shared widgets");
} finally {
  unlinkSync(fixture);
}
