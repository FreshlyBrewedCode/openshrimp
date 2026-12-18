import { expect, test } from "bun:test";
import { MAX_PAGE_BYTES } from "@openshrimp/schema";
import { PageViewPush, parseLivePageResult } from "./live-page.ts";
import { DeviceMessage, HubMessage } from "./messages.ts";
import { MAX_INBOX_PAGES, PagesChange, PagesState, parsePageResult } from "./pages.ts";

const summary = {
  id: crypto.randomUUID(),
  title: "🦐".repeat(96),
  sender: "Client " + "x".repeat(40),
  sentAt: 8_000_000_000_000_000,
  readAt: 8_000_000_000_000_000,
  expiresAt: 8_000_000_604_800_000,
  kept: false,
};
const request = { t: "req", id: 0xffff_ffff, op: "page-open", pageId: summary.id } as const;
const page = {
  schemaVersion: 1,
  title: summary.title,
  parts: [{ type: "Text", id: "p", markdown: "Private details" }],
};

test("a full inbox, a complete turnover and the largest open response fit individual Noise frames", () => {
  const size = (m: unknown) => new TextEncoder().encode(JSON.stringify(m)).length;
  // shrimp-link MAX_BODY: Noise's 65,535 bytes less the tag and kind.
  const limit = 65_535 - 16 - 1;
  const set = Array.from({ length: MAX_INBOX_PAGES }, () => ({
    ...summary,
    id: crypto.randomUUID(),
  }));
  const snapshot = { t: "snapshot", topic: "pages", data: set };
  const change = {
    t: "change",
    topic: "pages",
    set,
    order: set.map((i) => i.id),
    del: set.map(() => crypto.randomUUID()),
  };
  expect(PagesState.safeParse(set).success).toBe(true);
  expect(PagesChange.safeParse(change).success).toBe(true);
  expect(size(snapshot)).toBeLessThanOrEqual(limit);
  expect(size(change)).toBeLessThanOrEqual(limit);
  const parts = Array.from({ length: 3 }, (_, i) => ({
    type: "Text",
    id: "p" + i,
    markdown: "🦐".repeat(1950),
  }));
  const last = { type: "Text", id: "end", markdown: '"' };
  const body = { ...page, parts: [...parts, last] };
  last.markdown += "a".repeat(MAX_PAGE_BYTES - size(body));
  expect(size(body)).toBe(MAX_PAGE_BYTES);
  const result = { gone: false, summary, page: body };
  expect(parsePageResult(request, result)).toEqual(result);
  expect(size({ t: "res", id: request.id, ok: true, result })).toBeLessThanOrEqual(limit);
  last.markdown += "a";
  expect(parsePageResult(request, result)).toBeNull();
  expect(DeviceMessage.safeParse(request).success).toBe(false);
  expect(HubMessage.safeParse(snapshot).success).toBe(false);
});

test("validate received titles, bodies and delivery identity, including in deltas", () => {
  for (const item of [
    { ...summary, title: "<i>Title" },
    { ...summary, page },
    { ...summary, request: "private" },
  ]) {
    expect(PagesState.safeParse([item]).success).toBe(false);
    expect(PagesChange.safeParse({ t: "change", topic: "pages", set: [item] }).success).toBe(false);
  }
  const good = { gone: false, summary, page };
  for (const bad of [
    { ...good, summary: { ...summary, id: crypto.randomUUID() } },
    { ...good, page: { ...page, title: "Other" } },
    { ...good, page: { ...page, schemaVersion: 2 } },
    {
      ...good,
      page: {
        ...page,
        parts: [{ type: "Link", id: "p", label: "Tap", url: "javascript:alert(1)" }],
      },
    },
    { ...good, page: { ...page, action: "answer" } },
    { gone: true, page },
  ])
    expect(parsePageResult(request, bad)).toBeNull();
  expect(parsePageResult({ ...request, op: "page-read" }, good)).toBeNull();
  expect(parsePageResult({ ...request, op: "page-keep", kept: true }, good)).toBeNull();
});

test("the largest live response and push fit the link and only carry bounded readings", () => {
  const watchId = crypto.randomUUID();
  const part = {
    partId: "a".repeat(24),
    kind: "list",
    revision: Number.MAX_SAFE_INTEGER,
    rows: Array.from({ length: 8 }, () => ({
      rowId: crypto.randomUUID(),
      text: "漢".repeat(20),
      done: false,
    })),
  };
  const parts = Array.from({ length: 4 }, (_, i) => ({ ...part, partId: "a".repeat(23) + i }));
  const view = { pageId: summary.id, watchId, state: { kind: "live", parts } };
  const req = { ...request, op: "page-watch" } as const;
  const push = { t: "page-view", view };
  const res = { t: "res", id: req.id, ok: true, result: view };
  for (const message of [push, res]) {
    expect(new TextEncoder().encode(JSON.stringify(message)).length).toBeLessThanOrEqual(65_518);
    expect(HubMessage.safeParse(message).success).toBe(false);
  }
  expect(parseLivePageResult(req, view)).toEqual(view);
  expect(PageViewPush.safeParse(push).success).toBe(true);
  for (const invalid of [
    [...parts, part],
    [part, part],
    [{ ...part, rows: [] }],
    [{ ...part, rows: [...part.rows, part.rows[0]] }],
    [{ ...part, rows: [part.rows[0], part.rows[0]] }],
    [{ ...part, rows: [{ ...part.rows[0], text: "<script>" }] }],
    [{ ...part, resourceId: crypto.randomUUID() }],
    [{ ...part, revision: 0 }],
    [{ partId: "clock", kind: "countdown", revision: 1, deadline: "noon", status: "running" }],
    [{ partId: "clock", kind: "unavailable", rows: part.rows }],
  ]) {
    const bad = { ...view, state: { kind: "live", parts: invalid } };
    expect(PageViewPush.safeParse({ ...push, view: bad }).success).toBe(false);
    expect(parseLivePageResult(req, bad)).toBeNull();
  }
  expect(parseLivePageResult(req, { ...view, pageId: crypto.randomUUID() })).toBeNull();
  expect(
    parseLivePageResult(
      { ...req, op: "page-unwatch", watchId },
      { pageId: summary.id, watchId: crypto.randomUUID() },
    ),
  ).toBeNull();
});
