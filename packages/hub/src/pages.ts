import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { MAX_INBOX_PAGES, PageSummary, type PageView } from "@openshrimp/protocol";
import { PageSchema, type Page } from "@openshrimp/schema";
import { z } from "zod";
import { BRAIN_OWNER } from "./brain/index.ts";
import { newerFormat } from "./format.ts";
import type { Clock, Log } from "./hub.ts";
import {
  ASSISTANT_SENDER,
  PageBindings,
  parseBindings,
  SetPageRow,
  type Bindings,
} from "./page-bindings.ts";
import { ResourceError, type ResourceStore } from "./resource-store.ts";
import { SnapshotFile, UncertainWrite } from "./snapshot-file.ts";
import type { TokenRecord } from "./tokens.ts";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_UNREAD = 20;
const MAX_RECEIPTS = 512; // Includes live pages, so retiring one can never overflow.
const MAX_BYTES = 2 * 1024 * 1024;

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
export const PageDelivery = z.strictObject({
  requestId: key.describe("Reuse for retries of this delivery only."),
  series: key.optional().describe("Reuse to replace the last edition unless kept."),
  page: PageSchema,
});

// This strict schema has only fixed properties and array indices in issue paths. Never
// quote unknown keys (they can be private too), received values or raw validator errors.
function deliveryProblem(error: z.ZodError): string {
  const issue = error.issues[0]!;
  const path = issue.path.join(".") || "arguments";
  const hint = () => {
    if (issue.code === "unrecognized_keys") return "Remove extra fields.";
    if (path === "requestId" || path === "series")
      return "Use 1–64 ASCII letters, digits, dots, underscores or dashes. Start with a letter or digit.";
    if (path.endsWith(".type")) return "Choose Text, Link, Comparison or Trend.";
    if (path.endsWith(".schemaVersion")) return "Use version 1.";
    if (issue.code === "custom") return issue.message; // Fixed catalog rules, e.g. Markdown grammar.
    if (issue.code === "too_big") return `Maximum ${issue.maximum}.`;
    if (issue.code === "too_small") return `Minimum ${issue.minimum}.`;
    if (issue.code === "invalid_type") return `Expected ${issue.expected}.`;
    if (path.endsWith(".id"))
      return "Start with a lowercase letter. Use up to 24 lowercase letters, digits or dashes.";
    return "Check the format.";
  };
  return `${path}: ${hint()} See guide {"topic":"page"}.`;
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z
  .int()
  .min(0)
  .max(8_640_000_000_000_000 - WEEK);
const Item = z.strictObject({
  id: PageSummary.shape.id,
  sender: PageSummary.shape.sender,
  request: digest,
  // A kept edition can outlive every later edition. Releasing it must not revive the series.
  series: digest.nullable(),
  superseded: z.boolean(),
  sentAt: time,
  readAt: time.nullable(),
  kept: z.boolean(),
  page: PageSchema,
});
type Item = z.infer<typeof Item>;
const Snapshot = z
  .strictObject({
    v: z.literal(1),
    items: z.array(Item).max(MAX_INBOX_PAGES),
    retired: z.array(z.strictObject({ request: digest, until: time })).max(MAX_RECEIPTS),
  })
  .refine(({ items, retired }) => {
    const keys = [...items, ...retired].map((x) => x.request);
    const series = items.flatMap((x) => (x.series && !x.superseded ? [x.series] : []));
    return (
      keys.length <= MAX_RECEIPTS &&
      new Set(keys).size === keys.length &&
      new Set(series).size === series.length &&
      new Set(items.map((x) => x.id)).size === items.length &&
      items.filter((x) => x.readAt === null).length <= MAX_UNREAD &&
      items.every((x) => !x.superseded || (x.kept && x.series !== null))
    );
  });
type Snapshot = z.infer<typeof Snapshot>;

export class InboxError extends Error {
  constructor(
    readonly code: "invalid" | "refused" | "conflict" | "gone" | "full" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}
const unavailable = () =>
  new InboxError("unavailable", "The page inbox is unavailable. Try again later.");
const hash = (scope: string, key: string) =>
  createHash("sha256")
    .update(JSON.stringify([scope, key]))
    .digest("hex");

const deadline = (x: Item) => (x.kept || x.readAt === null ? Infinity : x.readAt + WEEK);

function summary(x: Item): PageSummary {
  const { id, sender, sentAt, readAt, kept, page } = x;
  const end = deadline(x);
  return {
    id,
    sender,
    sentAt,
    readAt,
    kept,
    expiresAt: Number.isFinite(end) ? end : null,
    title: page.title,
  };
}
export type { PageSummary };

/** Only verified hub identities enter here. Neither a session token nor its hash goes on disk. */
function identity(by: typeof BRAIN_OWNER | TokenRecord) {
  if (by === BRAIN_OWNER) return { scope: BRAIN_OWNER, sender: ASSISTANT_SENDER };
  if (!by.grants.includes("compose") || !/^[A-Za-z0-9._-]{1,40}$/.test(by.name))
    throw new InboxError("refused", "Only an authorised assistant may send a page.");
  // Token names are reusable, and the short ID alone is only 32 bits.
  return { scope: "token:" + by.hash, sender: "Client " + by.name };
}

/**
 * One writer (serve), one atomic snapshot. A replacement, its predecessor's receipt and
 * the new page commit together. Synchronous mutations serialize acknowledgements from phones.
 * A damaged or newer snapshot disables just this inbox until restored, never starts it empty.
 */
export class PageInbox {
  private readonly file: SnapshotFile;
  private readonly bindings: PageBindings;
  private state: Snapshot | null = null;
  private cancel?: () => void;
  private writeFailed = false;
  private retryCleanupAt = 0;

  /** Best effort, after commit only. No replay on load or retry. */
  onDelivery?: (page: Pick<PageSummary, "id" | "sender" | "title">) => void;

  constructor(
    dir: string,
    private readonly clock: Clock,
    private readonly log: Log = () => {},
    {
      resources,
      flushDirectory,
    }: { resources?: ResourceStore; flushDirectory?: (fd: number) => void } = {},
  ) {
    this.bindings = new PageBindings(dir, resources, log, flushDirectory);
    this.file = new SnapshotFile(join(dir, "pages", "inbox.json"), MAX_BYTES, flushDirectory);
    try {
      const raw = this.file.read();
      if (raw === undefined) {
        this.state = { v: 1, items: [], retired: [] };
        return;
      }
      if (newerFormat(raw, 1)) {
        this.log("pages: newer inbox format, left untouched. Upgrade the hub to read it.");
        return;
      }
      // Reject oversized collections before Zod can build an issue per damaged entry.
      const fields = raw as Partial<Snapshot>;
      if (
        !Array.isArray(fields.items) ||
        fields.items.length > MAX_INBOX_PAGES ||
        !Array.isArray(fields.retired) ||
        fields.retired.length > MAX_RECEIPTS
      )
        throw unavailable();
      this.state = Snapshot.parse(raw);
    } catch {
      this.log(
        "pages: cannot read inbox, left untouched. Check permissions or restore a backup and restart.",
      );
      return;
    }
    this.sweep();
  }

  close() {
    this.cancel?.();
    this.state = null;
  }

  /** Only the owner link gets summaries. A fetch alone never acknowledges a read. */
  list(): PageSummary[] {
    return this.current(this.clock.now()).items.map(summary);
  }

  open(id: string): { summary: PageSummary; page: Page } | null {
    const item = this.current(this.clock.now()).items.find((x) => x.id === id);
    return item ? { summary: summary(item), page: structuredClone(item.page) } : null;
  }

  /** Internal owner projections only. Neither calling this nor closing a view changes retention. */
  project(pageId: string, partId: string) {
    const item = this.current(this.clock.now()).items.find((x) => x.id === pageId);
    return item ? this.bindings.project(item, partId) : null;
  }

  view(pageId: string): PageView["state"] {
    const item = this.current(this.clock.now()).items.find((x) => x.id === pageId);
    if (!item) return { kind: "gone" };
    const parts = this.bindings.readings(item);
    return parts.length ? { kind: "live", parts } : { kind: "static" };
  }

  setRow(input: unknown) {
    const tap = SetPageRow.safeParse(input);
    if (!tap.success) throw new ResourceError("invalid");
    const item = this.current(this.clock.now()).items.find((x) => x.id === tap.data.pageId);
    if (!item) throw new InboxError("gone", "The page has expired or been replaced.");
    this.bindings.setRow(item, tap.data);
  }

  markRead(id: string): PageSummary | null {
    const now = this.clock.now();
    const state = this.current(now);
    const item = state.items.find((x) => x.id === id);
    if (!item) return null;
    if (item.readAt !== null) return summary(item);
    const read = { ...item, readAt: now };
    this.commit({ ...state, items: state.items.map((x) => (x === item ? read : x)) });
    return summary(read);
  }

  setKept(id: string, kept: boolean): PageSummary | null {
    const now = this.clock.now();
    const state = this.current(now);
    const item = state.items.find((x) => x.id === id);
    if (!item) return null;
    if (item.kept === kept) return summary(item);
    const updated = { ...item, kept };
    if (!kept && (item.superseded || deadline(updated) <= now)) {
      this.commit({
        ...state,
        items: state.items.filter((x) => x !== item),
        retired: [...state.retired, { request: item.request, until: now + WEEK }],
      });
      return null;
    }
    this.commit({ ...state, items: state.items.map((x) => (x === item ? updated : x)) });
    return summary(updated);
  }

  /** Only a fresh delivery should trigger a notification. Never return page content to a sender. */
  deliver(
    by: typeof BRAIN_OWNER | TokenRecord,
    input: unknown,
  ): { id: string; duplicate: boolean } {
    return this.send(by, input, null);
  }

  /** Trusted hub path only. The public delivery envelope stays strictly static. */
  deliverBound(by: typeof BRAIN_OWNER | TokenRecord, input: unknown, bindings: unknown) {
    if (by !== BRAIN_OWNER) throw new ResourceError("refused");
    return this.send(by, input, parseBindings(bindings));
  }

  private send(by: typeof BRAIN_OWNER | TokenRecord, input: unknown, bindings: Bindings | null) {
    const { scope, sender } = identity(by);
    const parsed = PageDelivery.safeParse(input);
    if (!parsed.success) throw new InboxError("invalid", deliveryProblem(parsed.error));
    const { requestId, page } = parsed.data;
    const series = parsed.data.series ? hash(scope, parsed.data.series) : null;
    // Keep the delivery kind in the inbox receipt even if the binding file is lost.
    // A public request ID cannot contain a colon. Static receipts retain their v1 digest.
    const plain = hash(scope, requestId);
    const bound = hash(scope, "bound:" + requestId);
    const request = bindings ? bound : plain;
    const other = bindings ? plain : bound;
    const now = this.clock.now();
    const { items, retired } = this.current(now);
    if (retired.some((x) => x.request === request || x.request === other))
      throw new InboxError("gone", "Already delivered. The page has expired or been replaced.");
    const prior =
      items.find((x) => x.request === other) ?? items.find((x) => x.request === request);
    if (prior) {
      if (
        prior.request !== request ||
        prior.series !== series ||
        JSON.stringify(prior.page) !== JSON.stringify(page) ||
        (by === BRAIN_OWNER && !this.bindings.matches(prior, bindings))
      )
        throw new InboxError(
          "conflict",
          "This requestId already delivered another page. Use a new ID for a new delivery.",
        );
      return { id: prior.id, duplicate: true };
    }

    const previous = series ? items.find((x) => !x.superseded && x.series === series) : undefined;
    const rest = items.filter((x) => x !== previous || x.kept);
    if (rest.filter((x) => x.readAt === null).length >= MAX_UNREAD)
      throw new InboxError(
        "full",
        "There are 20 unread pages. Ask the owner to read one on the phone, then retry.",
      );
    if (rest.length >= MAX_INBOX_PAGES)
      throw new InboxError(
        "full",
        "The inbox is full. Release kept pages or wait for a page to expire, then retry.",
      );
    if (items.length + retired.length >= MAX_RECEIPTS)
      throw new InboxError(
        "full",
        "Too many recent deliveries. Wait for old receipts to expire, then retry.",
      );

    const id = randomUUID();
    const item: Item = {
      id,
      sender,
      request,
      series,
      superseded: false,
      sentAt: now,
      readAt: null,
      kept: false,
      page,
    };
    if (bindings) this.bindings.stage(item, items, bindings);
    this.commit({
      v: 1,
      items: [item, ...rest.map((x): Item => (x === previous ? { ...x, superseded: true } : x))],
      retired:
        previous && !previous.kept
          ? [...retired, { request: previous.request, until: now + WEEK }]
          : retired,
    });
    try {
      this.onDelivery?.({ id, sender, title: page.title });
    } catch {
      this.log("pages: delivered, but could not notify");
    }
    return { id, duplicate: false };
  }

  /** A delayed timer (or downtime) must never let a late Keep win. */
  private current(now: number): Snapshot {
    const state = this.state;
    if (!state || now < this.retryCleanupAt) throw unavailable();
    const items = state.items.filter((x) => deadline(x) > now);
    const retired = state.retired.filter((x) => x.until > now);
    if (items.length === state.items.length && retired.length === state.retired.length)
      return state;
    for (const x of state.items) {
      const end = deadline(x);
      if (end <= now && end + WEEK > now) retired.push({ request: x.request, until: end + WEEK });
    }
    const next = { ...state, items, retired };
    try {
      this.commit(next);
      this.retryCleanupAt = 0;
    } catch (error) {
      // The owner tick calls list() for each phone. Share the sweep backoff across readers.
      this.retryCleanupAt = now + 60_000;
      throw error;
    }
    return next;
  }

  private sweep() {
    if (!this.state) return;
    try {
      const prior = this.state;
      if (this.current(this.clock.now()) === prior) this.arm(); // commit re-arms on change
    } catch {
      if (!this.state) return;
      // A full disk at expiry blocks reads of stale pages. Retry without an immediate timer loop.
      this.cancel?.();
      this.cancel = this.clock.later(60_000, () => this.sweep());
    }
  }

  private arm() {
    this.cancel?.();
    if (!this.state) return;
    const next = Math.min(
      ...this.state.items.map(deadline),
      ...this.state.retired.map((x) => x.until),
    );
    if (Number.isFinite(next))
      this.cancel = this.clock.later(Math.max(0, Math.min(60_000, next - this.clock.now())), () =>
        this.sweep(),
      );
  }

  private commit(next: Snapshot) {
    try {
      this.file.write(next);
    } catch (error) {
      if (error instanceof UncertainWrite) {
        this.close();
        this.log("pages: cannot confirm inbox durability. Check storage and restart the hub.");
      }
      if (this.state && !this.writeFailed)
        this.log("pages: cannot save inbox. Check free space and permissions.");
      this.writeFailed = true;
      throw unavailable();
    }
    this.writeFailed = false;
    this.state = next;
    this.arm();
  }
}
