import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  ResourceVersion,
  SCHEMA_VERSION,
  type Resource,
  type WidgetSpec,
} from "@openshrimp/schema";
import { z } from "zod";
import { BRAIN_OWNER } from "./brain/index.ts";
import { newerFormat } from "./format.ts";
import type { Hub, Log, SetRow, Where } from "./hub.ts";
import { ResourceError, type ResourceStore } from "./resource-store.ts";
import { SnapshotFile, UncertainWrite } from "./snapshot-file.ts";

type Source = Exclude<Resource, { kind: "retired" }>;

/** Only the fields the ordinary, read-only catalog draws. No source or row IDs on the wire. */
export function resourceWidget(source: Source): WidgetSpec {
  if (source.kind === "list") {
    const current = source.rows.findIndex((row) => !row.done);
    const rows = source.rows.map(({ text, done }, i) => ({
      text,
      state: done ? "done" : i === current ? "current" : "todo",
    }));
    return {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: { type: "Widget", props: { status: "calm" }, children: ["list", "label"] },
        list: { type: "List", props: { rows } },
        label: { type: "Label", props: { text: "Checklist" } },
      },
    };
  }
  const running = source.status === "running";
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { kind: "timer", status: running ? "working" : "notice" },
        children: ["time", "label"],
      },
      time: running
        ? { type: "Value", props: { text: { $countdown: source.deadline } } }
        : {
            type: "Headline",
            props: { text: source.status === "completed" ? "Time is up" : "Cancelled" },
          },
      label: { type: "Label", props: { text: "Countdown" } },
    },
  };
}

export class DisplayFull extends Error {}
const MAX_DISPLAYS = 8;
const MAX_ENTRIES = 128; // One per live resource, including stop markers.
const hash = (entries: unknown) =>
  createHash("sha256").update(JSON.stringify(entries)).digest("hex");
const Entry = ResourceVersion.omit({ revision: true }).extend({
  kind: z.enum(["list", "countdown"]),
  displayRevision: z.int().positive(),
  active: z.boolean(),
});
type Entry = z.infer<typeof Entry>;
const Snapshot = z
  .strictObject({
    v: z.literal(1),
    entries: z.array(Entry).max(MAX_ENTRIES),
    checksum: z.string(),
  })
  .refine(
    ({ entries, checksum }) =>
      checksum === hash(entries) &&
      new Set(entries.map((x) => x.resourceId)).size === entries.length &&
      entries.filter((x) => x.active).length <= MAX_DISPLAYS,
  );

const DisplayInput = ResourceVersion.extend({ displayRevision: z.int().nonnegative().default(0) });

/** The brain's display choices. A stop changes no source revision, so keep its own guard
 * until retirement. A widget ID is local to this run and only ever refreshes that drawing. */
export class ResourceDisplays {
  private readonly file: SnapshotFile;
  private entries: Entry[] | null = null;
  private readonly widgets = new Map<string, string>();

  constructor(
    dir: string,
    private readonly resources: ResourceStore,
    private readonly hub: Hub,
    private readonly log: Log,
    flushDirectory?: (fd: number) => void,
  ) {
    this.file = new SnapshotFile(
      join(dir, "resources", "displays.json"),
      32 * 1024,
      flushDirectory,
    );
  }

  start() {
    const unsubscribe = this.hub.onWidgetEvent((e) => {
      if (e.kind !== "gone") return;
      for (const [resourceId, id] of this.widgets) {
        if (id !== e.id) continue;
        // A dismissed outcome frees its slot. Ended sources can never be shown again.
        this.widgets.delete(resourceId);
        if (this.entries) this.entries = this.entries.filter((x) => x.resourceId !== resourceId);
      }
    });
    // Only the scheduler can tell us that a timer just completed during startup.
    // Previously committed outcomes must never appear a second time.
    let overdue: Set<string> | undefined = new Set();
    this.resources.start(
      (r) => {
        if (this.entries) this.changed(r);
        else if (r.kind === "countdown" && r.status === "completed") overdue?.add(r.generation);
      },
      () => {
        unsubscribe();
        this.disable();
      },
    );
    try {
      const raw = this.file.read();
      if (newerFormat(raw, 1)) {
        this.log("displays: newer format, left untouched. Upgrade the hub to read it.");
        return;
      }
      const entries = raw === undefined ? [] : Snapshot.parse(raw).entries;
      this.entries = [];
      for (const entry of entries) {
        const source = this.resources.get(BRAIN_OWNER, entry);
        if (!source || source.kind !== entry.kind) continue;
        if (
          entry.active &&
          source.kind === "countdown" &&
          source.status !== "running" &&
          !overdue.has(source.generation)
        )
          continue;
        this.entries.push(entry);
        if (entry.active) this.draw(source);
      }
    } catch {
      this.disable();
      this.log("displays: cannot restore bindings. Check storage and restart.");
    } finally {
      overdue = undefined;
    }
  }

  private disable() {
    this.entries = null;
    for (const id of this.widgets.values()) this.hub.dismiss(id);
    this.widgets.clear();
  }

  // Capture the stable identities in drawing order. Never look up a row by
  // label, or apply an index to a newer reading at the time of the press.
  private rowWriter(source: Source): SetRow | undefined {
    if (source.kind !== "list") return;
    const { resourceId, generation, revision, rows } = source;
    return (widget, index, done) => {
      const row = rows[index];
      const binding = this.entries?.find((e) => e.resourceId === resourceId);
      if (
        !row ||
        row.done === done ||
        !binding?.active ||
        binding.kind !== "list" ||
        binding.generation !== generation ||
        this.widgets.get(resourceId) !== widget
      )
        return "stale";
      try {
        this.resources.edit(BRAIN_OWNER, {
          op: "set",
          resourceId,
          generation,
          revision,
          rowId: row.rowId,
          done,
        });
        return "saved";
      } catch (error) {
        return error instanceof ResourceError && error.code === "stale" ? "stale" : "unavailable";
      }
    };
  }

  private draw(source: Source, commit?: () => void) {
    const result = this.hub.showPrivate(
      resourceWidget(source),
      this.widgets.get(source.resourceId),
      {
        beforePublish: commit,
        setRow: this.rowWriter(source),
      },
    );
    if (!result.ok) throw new ResourceError("unavailable");
    this.widgets.set(source.resourceId, result.id);
  }

  private changed(resource: Resource) {
    if (!this.entries) return;
    const entry = this.entries.find((x) => x.resourceId === resource.resourceId);
    if (!entry || entry.generation !== resource.generation) return;
    const id = this.widgets.get(entry.resourceId);
    if (resource.kind === "retired") {
      // The durable retirement itself invalidates the reference, even if we crash now.
      this.entries = this.entries.filter((x) => x !== entry);
      this.widgets.delete(entry.resourceId);
      if (id) this.hub.dismiss(id);
    } else if (id && entry.kind === resource.kind) {
      try {
        this.draw(resource);
      } catch {
        this.disable();
        this.log("displays: could not refresh the drawing. Check storage and restart.");
      }
    }
  }

  private save(entries: Entry[]) {
    try {
      this.file.write({ v: 1, entries, checksum: hash(entries) });
    } catch (error) {
      if (error instanceof UncertainWrite) this.disable();
      this.log("displays: cannot confirm bindings. Check storage and restart.");
      throw new ResourceError("unavailable");
    }
    this.entries = entries;
  }

  describe(
    source: Resource,
  ):
    | { where: Where | "off" | "unavailable"; widget?: string; displayRevision?: number }
    | undefined {
    if (!this.entries) return { where: "unavailable" };
    const entry = this.entries.find(
      (x) => x.resourceId === source.resourceId && x.generation === source.generation,
    );
    if (!entry) return undefined;
    const widget = this.widgets.get(entry.resourceId);
    const where = widget && this.hub.where(widget);
    return {
      displayRevision: entry.displayRevision,
      ...(where ? { widget, where } : { where: "off" }),
    };
  }

  change(op: "show" | "stop", input: unknown) {
    const { resourceId, generation, revision, displayRevision } = DisplayInput.parse(input);
    const source = this.resources.get(BRAIN_OWNER, { resourceId, generation });
    if (!source || source.kind === "retired" || source.revision !== revision)
      throw new ResourceError("stale");
    if (!this.entries) throw new ResourceError("unavailable");
    const prior = this.entries.find((x) => x.resourceId === resourceId);
    const current = prior?.displayRevision ?? 0;
    const active = op === "show";
    if (active && source.kind === "countdown" && source.status !== "running")
      throw new ResourceError("ended");
    if (
      prior?.active === active &&
      (displayRevision === current || displayRevision === current - 1)
    ) {
      // A retry never redraws, especially on the shelf.
      const display = this.describe(source);
      if (active && !display?.widget) throw new ResourceError("unavailable");
      return { display };
    }
    if (displayRevision !== current || (!prior && !active)) throw new ResourceError("stale");
    if (current === Number.MAX_SAFE_INTEGER) throw new ResourceError("exhausted");
    const entries = this.entries.filter((x) => x !== prior);
    if (active && entries.filter((x) => x.active).length >= MAX_DISPLAYS) throw new DisplayFull();
    entries.push({
      resourceId,
      generation,
      kind: source.kind,
      displayRevision: current + 1,
      active,
    });
    if (active) {
      this.draw(source, () => this.save(entries));
    } else {
      this.save(entries);
      const id = this.widgets.get(resourceId);
      this.widgets.delete(resourceId);
      if (id) this.hub.dismiss(id);
    }
    return { display: this.describe(source) };
  }
}
