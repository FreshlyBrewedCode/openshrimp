import { z } from "zod";
import { ELEMENT_KEY } from "./widget.ts";

/** Authored content only (ADR 0018). Sender, delivery and retention live on the hub. */
export const PAGE_VERSION = 1;
/** One compact body leaves almost 40 KiB of the link's 65,518 bytes for its envelope. */
export const MAX_PAGE_BYTES = 24 * 1024;
const MAX_MARKDOWN = 2048;
const MAX_URL = 2048;
const markdownGuide =
  "Use up to 32 lines of paragraphs, ## headings, - bullets and **bold**. Put links in a Link part.";
const linkGuide = "Use an absolute HTTPS URL without credentials.";

// Allow ordinary right-to-left text, but no direction overrides, controls or lone surrogates.
const unsafe = /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]|<[!/?a-z]/iu;
const visible = /[^\s\p{Default_Ignorable_Code_Point}]/u;
export const plain = (max: number) =>
  z
    .string()
    .min(1)
    .max(max, { abort: true })
    .refine(
      (s) => visible.test(s) && !unsafe.test(s),
      "Use one line of plain text without markup or control characters.",
    );

export type PageSpan = { type: "text" | "bold"; text: string };
export type PageBlock =
  | { type: "heading" | "paragraph"; spans: PageSpan[] }
  | { type: "bullets"; items: PageSpan[][] };

/** A deliberately small grammar. Draw the spans as text, with no second Markdown or HTML pass. */
export function parsePageMarkdown(source: string): PageBlock[] | null {
  if (source.length > MAX_MARKDOWN * 2 || [...source].length > MAX_MARKDOWN) return null;
  const blocks: PageBlock[] = [];
  let list: PageSpan[][] | undefined;
  const lines = source.split(/\r?\n/);
  if (lines.length > 32) return null;
  for (const line of lines) {
    const bullet = line.startsWith("- ");
    if (!bullet) list = undefined;
    if (unsafe.test(line)) return null;
    if (!line.trim()) continue;
    const heading = line.startsWith("## ");
    const body = line.slice(heading ? 3 : bullet ? 2 : 0);
    // No indented/nested blocks, other heading levels, quotes, code, images or links.
    if (!visible.test(body) || /^(?:\s|#|>|[-+](?:\s|$)|\d+[.)]\s|---|~~~|___)/u.test(body))
      return null;
    if (/[[\]`]|:\/\//u.test(body)) return null;

    const pieces = body.split("**");
    if (pieces.length % 2 !== 1) return null;
    const spans: PageSpan[] = [];
    for (const [i, text] of pieces.entries()) {
      const bold = i % 2 === 1;
      if (text.includes("*") || (bold && !visible.test(text))) return null;
      if (text) spans.push({ type: bold ? "bold" : "text", text });
    }
    if (bullet) {
      if (!list) {
        list = [];
        blocks.push({ type: "bullets", items: list });
      }
      list.push(spans);
    } else {
      blocks.push({ type: heading ? "heading" : "paragraph", spans });
    }
  }
  return blocks.length ? blocks : null;
}

/** Show host (including a non-default port) alongside the label. Open href only on a tap. */
export function pageDestination(url: string): { host: string; href: string } | null {
  if (url.length > MAX_URL * 2 || [...url].length > MAX_URL) return null;
  if (/[\s\\<>\p{Cc}\p{Cf}\p{Cs}]/u.test(url)) return null;
  // URL alone repairs missing/extra slashes and drops empty userinfo. Refuse ambiguous input.
  const authority = /^https:\/\/([^/?#]+)/i.exec(url)?.[1];
  if (!authority || /[@%]/.test(authority) || authority.endsWith(":")) return null;
  try {
    const { protocol, host, hostname, href, username, password } = new URL(url);
    if (protocol !== "https:" || !host || username || password || href.length > MAX_URL)
      return null;
    // URL also accepts punctuation and empty labels as hosts. Check the ASCII form
    // after IDNA conversion. The URL parser already checks bracketed IPv6 addresses.
    if (
      !hostname.startsWith("[") &&
      (hostname.length > 253 ||
        hostname.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    )
      return null;
    return { host, href };
  } catch {
    return null;
  }
}

const id = z.string().regex(ELEMENT_KEY, { abort: true }).describe("Unique within this page.");
const figure = {
  id,
  title: plain(96),
  unit: plain(24),
  caption: plain(240),
};
const sample = z.strictObject({
  label: plain(64),
  value: z
    .number()
    .nonnegative()
    .nullable()
    .describe("null for a missing reading, 0 for a measured zero."),
});
const part = z.discriminatedUnion("type", [
  z.strictObject({
    id,
    type: z.literal("Text"),
    markdown: z
      .string()
      .min(1)
      .max(MAX_MARKDOWN, { abort: true })
      .refine((s) => parsePageMarkdown(s) !== null, markdownGuide)
      .describe(markdownGuide),
  }),
  z.strictObject({
    id,
    type: z.literal("Link"),
    label: plain(96),
    url: z
      .string()
      .min(1)
      .max(MAX_URL, { abort: true })
      .refine((s) => pageDestination(s) !== null, linkGuide)
      .describe(linkGuide),
  }),
  z.strictObject({
    ...figure,
    type: z.literal("Comparison"),
    samples: z.array(sample).min(2).max(8, { abort: true }),
  }),
  z.strictObject({
    ...figure,
    type: z.literal("Trend"),
    samples: z.array(sample).min(2).max(12, { abort: true }).describe("Oldest first."),
  }),
]);

export const PageSchema = z
  .strictObject({
    schemaVersion: z.literal(PAGE_VERSION),
    title: plain(96),
    parts: z.array(part).min(1).max(24, { abort: true }),
  })
  .superRefine((page, ctx) => {
    const seen = new Set<string>();
    for (const [i, part] of page.parts.entries()) {
      if (seen.has(part.id))
        ctx.addIssue({
          code: "custom",
          path: ["parts", i, "id"],
          message: "Give each part a different id.",
        });
      seen.add(part.id);
    }
    if (new TextEncoder().encode(JSON.stringify(page)).length > MAX_PAGE_BYTES)
      ctx.addIssue({
        code: "custom",
        message: "Shorten the page to at most 24 KiB of compact UTF-8 JSON.",
      });
  });
export type Page = z.infer<typeof PageSchema>;
export type PagePart = Page["parts"][number];
