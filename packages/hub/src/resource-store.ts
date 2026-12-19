import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { ResourceSchema, type Resource } from "@openshrimp/schema";
import { z } from "zod";
import { BRAIN_OWNER } from "./brain/index.ts";
import { newerFormat } from "./format.ts";
import type { Clock, Log } from "./hub.ts";
import { transitionResource, type ResourceCommand } from "./resources.ts";
import { SnapshotFile, UncertainWrite } from "./snapshot-file.ts";
import type { TokenRecord } from "./tokens.ts";

const MAX_LIVE = 128;
const MAX_RECEIPTS = 512; // Includes every live source, so retirement always fits.
const MAX_BYTES = 512 * 1024;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_SLEEP = 60_000;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const requestId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const Create = z.discriminatedUnion("kind", [
  z.strictObject({ requestId, kind: z.literal("list"), rows: z.array(z.string()).max(8) }),
  z.strictObject({ requestId, kind: z.literal("countdown"), deadline: z.string() }),
]);

const Entry = z.strictObject({
  owner: digest,
  request: digest,
  resource: ResourceSchema,
  until: z.int().nonnegative().nullable(),
});
type Entry = z.infer<typeof Entry>;

const Snapshot = z
  .strictObject({
    v: z.literal(1),
    entries: z.array(Entry).max(MAX_RECEIPTS),
    checksum: digest,
  })
  .refine(({ entries }) => {
    const ids = new Set<string>();
    const requests = new Set<string>();
    let live = 0;
    for (const { resource, request, until } of entries) {
      if (requests.has(request)) return false;
      requests.add(request);
      const keys = [
        resource.resourceId,
        resource.generation,
        ...(resource.kind === "list" ? resource.rows.map((row) => row.rowId) : []),
      ];
      for (const key of keys) {
        if (ids.has(key)) return false;
        ids.add(key);
      }
      if (resource.kind === "retired") {
        if (until === null || resource.revision < 2) return false;
      } else {
        live++;
        if (until !== null || live > MAX_LIVE) return false;
        if (
          resource.kind === "countdown" &&
          resource.revision !== (resource.status === "running" ? 1 : 2)
        )
          return false;
      }
    }
    return true;
  });

type Ref = Pick<Resource, "resourceId" | "generation">;
type Edit = Exclude<ResourceCommand, { op: "complete" }>;
type Rejection = Extract<ReturnType<typeof transitionResource>, { ok: false }>["reason"];
export class ResourceError extends Error {
  constructor(readonly code: Rejection | "refused" | "unavailable" | "conflict" | "full") {
    super(`Resource operation failed (${code}).`);
  }
}

// Only trusted hub code supplies the verified identity, separately from any input. The
// credential's name can be reused. Neither it nor the credential hash belongs in the snapshot.
// This is an ownership check only. No token, app or peer gets a route into this store.
type Sender = typeof BRAIN_OWNER | TokenRecord;
function scope(by: Sender): string {
  if (by === BRAIN_OWNER) return hash(["resource", BRAIN_OWNER]);
  if (!by.grants.includes("compose") || !digest.safeParse(by.hash).success)
    throw new ResourceError("refused");
  return hash(["resource", "token", by.hash]);
}

function due({ resource, until }: Entry) {
  return resource.kind === "countdown" && resource.status === "running"
    ? Date.parse(resource.deadline)
    : (until ?? Infinity);
}

/** One synchronous writer. A committed array is immutable, including its row objects.
 * A callback for an older array can never act on a newer generation or revision. */
export class ResourceStore {
  private readonly file: SnapshotFile;
  // Undefined before start, null when closed or unavailable. Never reopen an uncertain writer.
  private entries?: Entry[] | null;
  private cancel?: () => void;
  private writeFailed = false;
  private listener?: (resource: Resource) => void;
  private onClose?: () => void;

  constructor(
    dir: string,
    private readonly clock: Clock,
    private readonly log: Log = () => {},
    flushDirectory?: (fd: number) => void,
  ) {
    this.file = new SnapshotFile(join(dir, "resources", "state.json"), MAX_BYTES, flushDirectory);
  }

  /** After bind, with the listener in place before reconciling downtime. Never replay ended timers. */
  start(onChange?: (resource: Resource) => void, onClose?: () => void) {
    if (this.entries !== undefined) return;
    this.entries = null;
    this.listener = onChange;
    this.onClose = onClose;
    try {
      const raw = this.file.read();
      if (raw === undefined) {
        this.entries = [];
        return;
      }
      if (newerFormat(raw, 1)) {
        this.log("resources: newer format, left untouched. Upgrade the hub to read it.");
        return;
      }
      const fields = raw as Partial<z.infer<typeof Snapshot>>;
      if (
        !Array.isArray(fields.entries) ||
        fields.entries.length > MAX_RECEIPTS ||
        fields.checksum !== hash(fields.entries)
      )
        throw new ResourceError("invalid");
      this.entries = Snapshot.parse(raw).entries;
    } catch {
      this.log(
        "resources: cannot read snapshot, left untouched. Check permissions or restore a backup and restart.",
      );
      return;
    }
    this.sweep();
  }

  close() {
    this.cancel?.();
    this.cancel = undefined;
    this.entries = null;
    this.listener = undefined;
    this.onClose?.();
    this.onClose = undefined;
  }

  private current() {
    if (!this.entries) throw new ResourceError("unavailable");
    return this.entries;
  }

  /** A stable cursor even if a source on an earlier page is retired between calls. */
  find(by: Sender, after?: Resource["resourceId"]) {
    const owner = scope(by);
    const matches = this.current()
      .filter(
        (x) => x.owner === owner && x.until === null && (!after || x.resource.resourceId > after),
      )
      .map((x) => x.resource)
      .sort((a, b) => (a.resourceId < b.resourceId ? -1 : 1));
    const resources = structuredClone(matches.slice(0, 8));
    return {
      resources,
      next: matches.length > resources.length ? resources.at(-1)!.resourceId : null,
    };
  }

  get(by: Sender, ref: Ref): Resource | null {
    const owner = scope(by);
    const entry = this.current().find(
      (x) =>
        x.owner === owner &&
        x.resource.resourceId === ref.resourceId &&
        x.resource.generation === ref.generation,
    );
    return entry ? structuredClone(entry.resource) : null;
  }

  create(by: Sender, input: unknown): { resource: Resource; duplicate: boolean } {
    const owner = scope(by);
    const entries = this.current();
    const parsed = Create.safeParse(input);
    if (!parsed.success) throw new ResourceError("invalid");
    const draft = parsed.data;
    const request = hash([owner, draft.requestId]);
    const now = this.clock.now();
    const kept = entries.filter((x) => x.until === null || x.until > now);
    const prior = kept.find((x) => x.request === request && x.owner === owner)?.resource;
    if (prior) {
      if (prior.kind === "retired") throw new ResourceError("retired");
      // Row texts and order, like the deadline, are immutable for this generation.
      const same =
        prior.kind === "list"
          ? draft.kind === "list" &&
            draft.rows.length === prior.rows.length &&
            prior.rows.every((row, i) => row.text === draft.rows[i])
          : draft.kind === "countdown" && prior.deadline === draft.deadline;
      if (!same) throw new ResourceError("conflict");
      return { resource: structuredClone(prior), duplicate: true };
    }
    if (kept.length >= MAX_RECEIPTS || kept.filter((x) => x.until === null).length >= MAX_LIVE)
      throw new ResourceError("full");

    const initial = ResourceSchema.safeParse({
      resourceId: randomUUID(),
      generation: randomUUID(),
      revision: 1,
      ...(draft.kind === "list"
        ? {
            kind: "list",
            rows: draft.rows.map((text) => ({ rowId: randomUUID(), text, done: false })),
          }
        : { kind: "countdown", deadline: draft.deadline, status: "running" }),
    });
    if (!initial.success || (draft.kind === "countdown" && Date.parse(draft.deadline) <= now))
      throw new ResourceError("invalid");
    const resource = initial.data;
    this.commit([...kept, { owner, request, resource, until: null }], [resource]);
    return { resource: structuredClone(resource), duplicate: false };
  }

  /** An authorised hub edit names exactly the version seen. Only sweep can complete. */
  edit(by: Sender, edit: Edit): Resource {
    const owner = scope(by);
    const entries = this.current();
    if (edit.op !== "set" && edit.op !== "cancel" && edit.op !== "retire")
      throw new ResourceError("invalid");
    const entry = entries.find(
      (x) => x.owner === owner && x.resource.resourceId === edit.resourceId,
    );
    if (!entry) throw new ResourceError("stale");
    const now = this.clock.now();
    const result = transitionResource(entry.resource, edit, now);
    if (!result.ok) throw new ResourceError(result.reason);
    const resource = result.next;
    const updated = { ...entry, resource, until: resource.kind === "retired" ? now + WEEK : null };
    this.commit(
      entries.map((x) => (x === entry ? updated : x)),
      [resource],
    );
    return structuredClone(resource);
  }

  private commit(entries: Entry[], changed: Resource[]) {
    try {
      this.file.write({ v: 1, entries, checksum: hash(entries) });
    } catch (error) {
      if (error instanceof UncertainWrite) {
        this.close();
        this.log(
          "resources: cannot confirm snapshot durability. Check storage and restart the hub.",
        );
      } else if (!this.writeFailed) {
        this.log("resources: cannot save snapshot. Check free space and permissions.");
      }
      this.writeFailed = true;
      throw new ResourceError("unavailable");
    }
    this.writeFailed = false;
    this.entries = entries;
    this.arm(entries);
    const failed = () => this.log("resources: change committed but listener failed.");
    for (const resource of changed) {
      if (!this.listener) break;
      try {
        Promise.resolve(this.listener(structuredClone(resource))).catch(failed);
      } catch {
        failed();
      }
    }
  }

  private arm(entries: Entry[], retry = false) {
    this.cancel?.();
    const next = Math.min(...entries.map(due));
    if (!Number.isFinite(next)) return;
    const delay = retry ? MAX_SLEEP : Math.max(0, Math.min(MAX_SLEEP, next - this.clock.now()));
    this.cancel = this.clock.later(delay, () => {
      if (this.entries === entries) this.sweep();
    });
  }

  private sweep() {
    const entries = this.current();
    const now = this.clock.now();
    const completed: Resource[] = [];
    const next = entries
      .filter((x) => x.until === null || x.until > now)
      .map((entry) => {
        if (due(entry) > now) return entry;
        const { resourceId, generation, revision } = entry.resource;
        const result = transitionResource(
          entry.resource,
          { op: "complete", resourceId, generation, revision },
          now,
        );
        if (!result.ok) return entry;
        completed.push(result.next);
        return { ...entry, resource: result.next };
      });
    if (!completed.length && next.length === entries.length) return this.arm(entries);
    try {
      this.commit(next, completed);
    } catch {
      // Only a pre-rename failure leaves a known snapshot to retry. Cancellation can still win.
      if (this.entries === entries) this.arm(entries, true);
    }
  }
}
