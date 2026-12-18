import { ELEMENT_KEY, ResourceRowId, ResourceSchema, ResourceVersion } from "@openshrimp/schema";
import { z } from "zod";
import type { OwnerRequest, OwnerResults } from "./owner.ts";
import { PageSummary } from "./pages.ts";

export const LIVE_PAGE_OPS = ["page-watch", "page-unwatch", "page-set-row"] as const;
export type LivePageRequest = Extract<OwnerRequest, { op: (typeof LIVE_PAGE_OPS)[number] }>;
export const isLivePageOp = (op: string): op is LivePageRequest["op"] =>
  LIVE_PAGE_OPS.some((o) => o === op);

const partId = z.string().regex(ELEMENT_KEY);
export const PageWatch = z.strictObject({
  pageId: PageSummary.shape.id,
  watchId: z.uuidv4().lowercase(),
});
/** Before receiving the UUID, the opener can cancel by its connection-local request ID. */
export const PageUnwatch = PageWatch.extend({
  watchId: z.union([PageWatch.shape.watchId, z.strictObject({ requestId: z.uint32() })]),
});
export const PageRow = PageWatch.extend({
  partId,
  revision: ResourceVersion.shape.revision,
  rowId: ResourceRowId,
  done: z.boolean(),
});

// Pick only display fields. The source identity and generation stay inside the hub.
const [list, countdown] = ResourceSchema.options;
const part = z.discriminatedUnion("kind", [
  list.pick({ kind: true, revision: true, rows: true }).extend({ partId }),
  countdown.pick({ kind: true, revision: true, deadline: true, status: true }).extend({ partId }),
  z.strictObject({ partId, kind: z.literal("unavailable") }),
]);
export type PageReading = z.infer<typeof part>;
export const PageView = PageWatch.extend({
  state: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("static") }),
    z.strictObject({ kind: z.literal("gone") }),
    z.strictObject({ kind: z.literal("unavailable") }),
    z.strictObject({
      kind: z.literal("live"),
      parts: z
        .array(part)
        .min(1)
        .max(4)
        .refine((parts) => new Set(parts.map((p) => p.partId)).size === parts.length),
    }),
  ]),
});
export type PageView = z.infer<typeof PageView>;
export const PageViewPush = z.strictObject({ t: z.literal("page-view"), view: PageView });

/** Check both the watch that offered the row and the exact reading the caller saw. */
export function offersPageRow(view: PageView | null, tap: z.infer<typeof PageRow>): boolean {
  if (
    !view ||
    view.pageId !== tap.pageId ||
    view.watchId !== tap.watchId ||
    view.state.kind !== "live"
  )
    return false;
  const p = view.state.parts.find((p) => p.partId === tap.partId);
  return (
    p?.kind === "list" &&
    p.revision === tap.revision &&
    p.rows.some((r) => r.rowId === tap.rowId && r.done !== tap.done)
  );
}

export function parseLivePageResult(
  request: LivePageRequest,
  result: unknown,
): OwnerResults[LivePageRequest["op"]] | null {
  if (request.op === "page-watch") {
    const r = PageView.safeParse(result);
    return r.success && r.data.pageId === request.pageId ? r.data : null;
  }
  if (request.op === "page-unwatch") {
    const r = PageUnwatch.safeParse(result);
    return r.success &&
      r.data.pageId === request.pageId &&
      (typeof request.watchId === "string"
        ? r.data.watchId === request.watchId
        : typeof r.data.watchId !== "string" &&
          r.data.watchId.requestId === request.watchId.requestId)
      ? r.data
      : null;
  }
  const r = PageRow.safeParse(result);
  return r.success &&
    r.data.pageId === request.pageId &&
    r.data.watchId === request.watchId &&
    r.data.partId === request.partId &&
    r.data.rowId === request.rowId &&
    r.data.done === request.done &&
    r.data.revision === request.revision + 1
    ? r.data
    : null;
}
