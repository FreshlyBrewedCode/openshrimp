import { PageSchema } from "@openshrimp/schema";
import { z } from "zod";
import type { OwnerRequest } from "./owner.ts";

/** All three ops in the welcome also offer the pages topic. */
export const PAGE_OPS = ["page-open", "page-read", "page-keep"] as const;
export type PageRequest = Extract<OwnerRequest, { op: (typeof PAGE_OPS)[number] }>;
export const isPageOp = (op: string): op is PageRequest["op"] => PAGE_OPS.some((o) => o === op);

export const MAX_INBOX_PAGES = 80;
const time = z.int().min(0).max(8_640_000_000_000_000);
export const PageSummary = z.strictObject({
  id: z.uuidv4(),
  sender: z.string().regex(/^(?:Your assistant|Client [A-Za-z0-9._-]{1,40})$/),
  title: PageSchema.shape.title,
  sentAt: time,
  readAt: time.nullable(),
  kept: z.boolean(),
  expiresAt: time.nullable(),
});
export type PageSummary = z.infer<typeof PageSummary>;

const summaries = z
  .array(PageSummary)
  .max(MAX_INBOX_PAGES)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length);
const ids = z
  .array(PageSummary.shape.id)
  .max(MAX_INBOX_PAGES)
  .refine((items) => new Set(items).size === items.length);

/** A failed read must never look like an empty inbox. Recovery sends a fresh snapshot. */
export const PagesState = z.union([summaries, z.strictObject({ unavailable: z.literal(true) })]);
export type PagesState = z.infer<typeof PagesState>;
export const PagesChange = z.strictObject({
  t: z.literal("change"),
  topic: z.literal("pages"),
  set: summaries.optional(),
  del: ids.optional(),
  order: ids.optional(),
});

const gone = z.strictObject({ gone: z.literal(true) });
const present = z.strictObject({ gone: z.literal(false), summary: PageSummary });
const opened = present
  .extend({ page: PageSchema })
  .refine(({ summary, page }) => summary.title === page.title);
const openResult = z.union([gone, opened]);
const updateResult = z.union([gone, present]);
export type PageOpenResult = z.infer<typeof openResult>;
export type PageUpdateResult = z.infer<typeof updateResult>;

/** Only the pending request identifies a response's op and intended delivery. */
export function parsePageResult(request: PageRequest, result: unknown) {
  const schema = request.op === "page-open" ? openResult : updateResult;
  const r = schema.safeParse(result);
  return r.success && (r.data.gone || r.data.summary.id === request.pageId) ? r.data : null;
}
