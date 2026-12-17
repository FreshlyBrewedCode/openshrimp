import { z } from "zod";
import { Countdown } from "./time.ts";

// #313. One resolved document, including the values the hub elected to share.
// The reader cannot name a store, an app function or an arbitrary widget.
const label = z.string().min(1).max(64);
const point = z.strictObject({ label, value: z.number().min(0).max(9999) });
const row = z.strictObject({
  id: z.string().regex(/^[a-z]{1,20}$/),
  text: label,
  done: z.boolean(),
});
export const Page = z
  .strictObject({
    version: z.literal(1),
    title: label,
    sent: z.number().int().positive(),
    parts: z
      .array(
        z.discriminatedUnion("type", [
          z.strictObject({ type: z.literal("Markdown"), text: z.string().min(1).max(2000) }),
          z.strictObject({
            type: z.enum(["Bars", "Trend"]),
            title: label,
            unit: z.string().max(8),
            points: z.array(point).min(2).max(6),
            caption: z.string().max(150),
          }),
          z.strictObject({ type: z.literal("Value"), label, time: Countdown.nullable() }),
          z.strictObject({
            type: z.literal("List"),
            label,
            source: z
              .strictObject({
                rev: z.number().int().positive(),
                rows: z
                  .array(row)
                  .min(1)
                  .max(4)
                  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length),
              })
              .nullable(),
          }),
        ]),
      )
      .min(1)
      .max(12),
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 12288,
    "page exceeds 12 KiB",
  );
export type Page = z.infer<typeof Page>;
export type PagePart = Page["parts"][number];
