import { createHash } from "node:crypto";
import { join } from "node:path";
import { MAX_INBOX_PAGES, PageSummary, type PageReading } from "@openshrimp/protocol";
import { ELEMENT_KEY, ResourceRowId, ResourceVersion, type Page } from "@openshrimp/schema";
import { z } from "zod";
import { BRAIN_OWNER } from "./brain/index.ts";
import { newerFormat } from "./format.ts";
import type { Log } from "./hub.ts";
import { ResourceError, type ResourceStore } from "./resource-store.ts";
import { SnapshotFile, UncertainWrite } from "./snapshot-file.ts";

export const ASSISTANT_SENDER = "Your assistant";

// One extra slot for a replacement while its predecessor is still authoritative.
const MAX_ENTRIES = MAX_INBOX_PAGES + 1;
const MAX_BYTES = 192 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const partId = z.string().regex(ELEMENT_KEY);
const source = ResourceVersion.omit({ revision: true }).extend({ partId });
const binding = z.discriminatedUnion("kind", [
  source.extend({
    kind: z.literal("list"),
    rowIds: z
      .array(ResourceRowId)
      .min(1)
      .max(8)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  source.extend({ kind: z.literal("countdown") }),
]);
const parts = z
  .array(binding)
  .min(1)
  .max(4)
  .refine((xs) => new Set(xs.map((x) => x.partId)).size === xs.length);
export type Bindings = z.infer<typeof parts>;

export function parseBindings(input: unknown): Bindings {
  const parsed = parts.safeParse(input);
  if (!parsed.success) throw new ResourceError("invalid");
  // The page and source determine order. Compare part and row membership on retries.
  for (const part of parsed.data) if (part.kind === "list") part.rowIds.sort();
  return parsed.data.sort((a, b) => (a.partId < b.partId ? -1 : 1));
}

export const SetPageRow = z.strictObject({
  pageId: PageSummary.shape.id,
  partId,
  revision: ResourceVersion.shape.revision,
  rowId: ResourceRowId,
  done: z.boolean(),
});

const Entry = z.strictObject({ id: PageSummary.shape.id, delivery: digest, parts });
type Entry = z.infer<typeof Entry>;
const Snapshot = z
  .strictObject({
    v: z.literal(1),
    entries: z.array(Entry).max(MAX_ENTRIES),
    checksum: digest,
  })
  .refine(({ entries }) => new Set(entries.map((x) => x.id)).size === entries.length);

// Include the sender-scoped request and the exact fallback. Read, Keep and supersession
// can change independently while the same delivery remains in the inbox.
type Delivery = {
  id: string;
  sender: string;
  request: string;
  series: string | null;
  sentAt: number;
  page: Page;
};
function fingerprint({ id, sender, request, series, sentAt, page }: Delivery) {
  return hash([id, sender, request, series, sentAt, page]);
}

/** Private to PageInbox. Never resolve by delivery ID alone, even for an edit. */
export class PageBindings {
  private readonly file: SnapshotFile;
  private entries: Entry[] | null = null;

  constructor(
    dir: string,
    private readonly resources: ResourceStore | undefined,
    private readonly log: Log,
    flushDirectory?: (fd: number) => void,
  ) {
    this.file = new SnapshotFile(join(dir, "pages", "bindings.json"), MAX_BYTES, flushDirectory);
    try {
      const raw = this.file.read();
      if (raw === undefined) {
        this.entries = [];
        return;
      }
      if (newerFormat(raw, 1)) {
        log("pages: newer binding format, left untouched. Upgrade the hub to read it.");
        return;
      }
      const fields = raw as Partial<z.infer<typeof Snapshot>>;
      if (
        !Array.isArray(fields.entries) ||
        fields.entries.length > MAX_ENTRIES ||
        fields.checksum !== hash(fields.entries)
      )
        throw new ResourceError("invalid");
      this.entries = Snapshot.parse(raw).entries;
    } catch {
      log("pages: cannot read bindings, left untouched. Check storage and restart.");
    }
  }

  private current() {
    if (!this.entries) throw new ResourceError("unavailable");
    return this.entries;
  }

  private find(item: Delivery) {
    const entry = this.current().find((x) => x.id === item.id);
    if (!entry) return null;
    if (item.sender !== ASSISTANT_SENDER || entry.delivery !== fingerprint(item))
      throw new ResourceError("unavailable");
    return entry.parts;
  }

  matches(item: Delivery, requested: Bindings | null) {
    // Even after retirement, the original receipt can be retried but never rebound.
    return JSON.stringify(this.find(item)) === JSON.stringify(requested);
  }

  private get store() {
    if (!this.resources) throw new ResourceError("unavailable");
    return this.resources;
  }

  private reading(item: Delivery, part: Bindings[number]) {
    if (!item.page.parts.some((p) => p.id === part.partId && p.type === "Text")) return null;
    const resource = this.store.get(BRAIN_OWNER, part);
    if (resource?.kind === "countdown" && part.kind === "countdown") {
      const { kind, revision, deadline, status } = resource;
      return { kind, revision, deadline, status };
    }
    if (resource?.kind !== "list" || part.kind !== "list") return null;
    const rows = resource.rows.filter((row) => part.rowIds.includes(row.rowId));
    if (rows.length !== part.rowIds.length) return null;
    return { kind: resource.kind, revision: resource.revision, rows };
  }

  /** Flush before the inbox rename. Never drop a still-reachable predecessor here.
   * If either write fails, the next stage collects the unreachable UUID. */
  stage(item: Delivery, current: readonly Delivery[], requested: Bindings) {
    const prior = this.current();
    for (const part of requested) {
      if (!this.reading(item, part)) throw new ResourceError("refused");
    }
    const ids = new Set(current.map((x) => x.id));
    const entries = prior.filter((x) => ids.has(x.id));
    entries.push({ id: item.id, delivery: fingerprint(item), parts: requested });
    try {
      this.file.write({ v: 1, entries, checksum: hash(entries) });
    } catch (error) {
      if (error instanceof UncertainWrite) {
        this.entries = null;
        this.log("pages: cannot confirm binding durability. Check storage and restart.");
      } else {
        this.log("pages: cannot save bindings. Check free space and permissions.");
      }
      throw new ResourceError("unavailable");
    }
    this.entries = entries;
  }

  /** Resolve the bindings once, in reading order. An absent source still has a place. */
  readings(item: Delivery): PageReading[] {
    const parts = this.find(item);
    if (!parts) return [];
    const readings: PageReading[] = [];
    for (const { id } of item.page.parts) {
      const part = parts.find((p) => p.partId === id);
      if (part)
        readings.push({ partId: id, ...(this.reading(item, part) ?? { kind: "unavailable" }) });
    }
    return readings;
  }

  project(item: Delivery, partId: string) {
    const part = this.find(item)?.find((x) => x.partId === partId);
    return part ? this.reading(item, part) : null;
  }

  setRow(item: Delivery, tap: z.infer<typeof SetPageRow>) {
    const part = this.find(item)?.find((x) => x.partId === tap.partId);
    if (
      !part ||
      part.kind !== "list" ||
      !part.rowIds.includes(tap.rowId) ||
      !this.reading(item, part)
    )
      throw new ResourceError("refused");
    // No yield between the inbox lookup and the resource store's compare and commit.
    this.store.edit(BRAIN_OWNER, {
      op: "set",
      resourceId: part.resourceId,
      generation: part.generation,
      revision: tap.revision,
      rowId: tap.rowId,
      done: tap.done,
    });
  }
}
