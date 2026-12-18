import { z } from "zod";
import { LIST_ROWS_MAX, LIST_TEXT_MAX } from "./catalog.ts";
import { plain } from "./page.ts";
import { Timestamp } from "./time.ts";

// Hub-issued identities. One spelling per UUID, separate types even where the values look alike.
const opaque = z.uuidv4().lowercase();
export const ResourceRowId = opaque.brand<"ResourceRowId">();
export const ResourceVersion = z.strictObject({
  resourceId: opaque.brand<"ResourceId">(),
  generation: opaque.brand<"ResourceGeneration">(),
  revision: z.int().positive(),
});

const row = z.strictObject({
  rowId: ResourceRowId,
  text: plain(LIST_TEXT_MAX),
  done: z.boolean(),
});
const rows = z
  .array(row)
  .min(1)
  .max(LIST_ROWS_MAX, { abort: true })
  .refine((items) => new Set(items.map((item) => item.rowId)).size === items.length);

// The device parser needs seconds. Both clocks count in milliseconds.
const deadline = Timestamp.refine(
  (s) => s[16] === ":" && !/\.\d{4}/.test(s) && Number.isFinite(Date.parse(s)),
);

/** Hub-owned data (ADR 0018). A retired source keeps only its version. */
export const ResourceSchema = z.discriminatedUnion("kind", [
  ResourceVersion.extend({ kind: z.literal("list"), rows }),
  ResourceVersion.extend({
    kind: z.literal("countdown"),
    deadline,
    status: z.enum(["running", "cancelled", "completed"]),
  }),
  ResourceVersion.extend({ kind: z.literal("retired") }),
]);
export type Resource = z.infer<typeof ResourceSchema>;
