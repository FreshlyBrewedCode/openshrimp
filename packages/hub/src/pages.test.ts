import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_PAGE_BYTES } from "@openshrimp/schema";
import { BRAIN_OWNER } from "./brain/index.ts";
import { openData } from "./data.ts";
import { InboxError, PageInbox } from "./pages.ts";
import { ManualClock } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const input = (requestId: string, series?: string) => ({
  requestId,
  series,
  page: {
    schemaVersion: 1 as const,
    title: "Private report",
    parts: [{ type: "Text" as const, id: "p", markdown: "Private details" }],
  },
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "osh-pages-"));
  const file = join(dir, "pages", "inbox.json");
  const lines: string[] = [];
  const clock = new ManualClock();
  const log = (line: string) => lines.push(line);
  const reopen = () => new PageInbox(dir, clock, log);
  const data = openData(dir, { clock, log, timeZone: "UTC" });
  cleanups.push(() => {
    data.pages.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    file,
    lines,
    clock,
    box: data.pages,
    reopen,
    text: () => readFileSync(file, "utf8"),
  };
}

test("trusted sender only, strict envelopes, isolated snapshots and private files", () => {
  const { dir, file, lines, box, text } = setup();
  const tokens = new TokenStore(join(dir, "config"));
  const args = input("private-request", "private-series");
  for (const bad of [
    { ...args, sender: "Your assistant" },
    { ...args, readAt: 0 },
    { ...args, requestId: "" },
    { ...args, series: "../other" },
    { ...args, page: { ...args.page, id: "forged" } },
    { ...args, page: { ...args.page, title: "<b>Private title</b>" } },
  ])
    expect(() => box.deliver(BRAIN_OWNER, bad)).toThrow(InboxError);
  expect(() => box.deliver(tokens.create("watched").record, args)).toThrow(/authorised/);
  expect(existsSync(file)).toBe(false);
  const { id } = box.deliver(BRAIN_OWNER, args);
  args.page.title = "mutated";
  box.open(id)!.page.parts[0]!.id = "mutated";
  box.list()[0]!.kept = true;
  expect(box.open(id)?.page).toEqual(input("another").page);
  expect(box.list()).toEqual([
    {
      id,
      sender: "Your assistant",
      title: "Private report",
      kept: false,
      sentAt: expect.any(Number),
      readAt: null,
      expiresAt: null,
    },
  ]);
  expect(statSync(join(dir, "pages")).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(text()).not.toContain("private-request");
  expect(text()).not.toContain("private-series");
  expect(lines).toEqual([]);
});

test("first acknowledgement wins across phones and restart, even after a long unread wait", async () => {
  const { box, clock, reopen, text } = setup();
  const { id } = box.deliver(BRAIN_OWNER, input("one"));
  clock.advance(3 * week);
  expect(box.open(id)?.summary.readAt).toBeNull();
  const now = clock.now();
  const ack = () =>
    Promise.resolve().then(() => {
      const result = box.markRead(id);
      clock.advance(1);
      return result;
    });
  const reads = await Promise.all([ack(), ack()]);
  expect(reads[0]).toEqual(reads[1]);
  expect(reads[0]).toMatchObject({ readAt: now, expiresAt: now + week });
  box.close();
  expect(clock.nextTimer()).toBeUndefined();
  const again = reopen();
  expect(again.markRead(id)).toEqual(reads[0]!);
  expect(clock.nextTimer()).toBe(clock.now() + 60_000);
  clock.advance(week - 2);
  expect(text()).not.toContain("Private");
  expect(again.open(id)).toBeNull();
  expect(again.markRead(id)).toBeNull();
  expect(again.setKept(id, true)).toBeNull();
  expect(() => again.deliver(BRAIN_OWNER, input("one"))).toThrow(/expired/);
  clock.advance(week);
  expect(JSON.parse(text()).retired).toEqual([]);
  expect(clock.nextTimer()).toBeUndefined();
});

test("Keep just before expiry survives restart, releasing returns to the original deadline", () => {
  const { box, clock, reopen } = setup();
  const { id } = box.deliver(BRAIN_OWNER, input("one"));
  const first = box.markRead(id);
  clock.advance(week - 1);
  expect(box.setKept(id, true)).toMatchObject({ kept: true, expiresAt: null });
  expect(box.setKept(id, false)).toEqual(first);
  box.setKept(id, true);
  box.close();
  clock.advance(2 * week);
  const again = reopen();
  expect(again.setKept(id, true)?.kept).toBe(true);
  expect(again.setKept(id, false)).toBeNull();
  expect(again.open(id)).toBeNull();
});

test("expiry wins at equality even before a delayed timer and while the hub was stopped", () => {
  const { box, clock, reopen, text } = setup();
  const a = box.deliver(BRAIN_OWNER, input("a"));
  const b = box.deliver(BRAIN_OWNER, input("b"));
  box.markRead(a.id);
  clock.t += week;
  expect(box.setKept(a.id, true)).toBeNull();
  box.markRead(b.id);
  box.close();
  clock.advance(week);
  const again = reopen();
  expect(text()).not.toContain("Private");
  expect(again.list()).toEqual([]);
});

test("sender-scoped series and retries, including a reissued token with the same name", () => {
  const { box, dir, reopen, text } = setup();
  const tokens = new TokenStore(join(dir, "config"));
  const { token, record } = tokens.create("writer", { grants: ["compose"] });
  const args = input("same", "weekly");
  const a = box.deliver(BRAIN_OWNER, args);
  const b = box.deliver(record, args);
  tokens.revoke(record.id);
  const c = box.deliver(tokens.create("writer", { grants: ["compose"] }).record, args);
  expect(box.list().map((x) => x.id)).toEqual([c.id, b.id, a.id]);
  expect(text()).not.toContain(token);
  expect(text()).not.toContain(record.hash);
  expect(box.open(b.id)?.summary.sender).toBe("Client writer");
  box.close();
  const again = reopen();
  const { title, parts, schemaVersion } = args.page;
  expect(again.deliver(BRAIN_OWNER, { ...args, page: { parts, title, schemaVersion } })).toEqual({
    id: a.id,
    duplicate: true,
  });
  expect(() =>
    again.deliver(BRAIN_OWNER, { ...args, page: { ...args.page, title: "Different" } }),
  ).toThrow(/new ID/);
  const fresh = again.deliver(BRAIN_OWNER, input("next", "weekly"));
  expect(again.open(a.id)).toBeNull();
  again.close();
  const last = reopen();
  expect(() => last.deliver(BRAIN_OWNER, args)).toThrow(/replaced/);
  expect(last.list().map((x) => x.id)).toEqual([fresh.id, c.id, b.id]);
});

test("several kept editions stay independent, releasing an old one leaves its successor alone", () => {
  const { box, reopen } = setup();
  const first = box.deliver(BRAIN_OWNER, input("first", "daily"));
  box.setKept(first.id, true);
  expect(box.markRead(first.id)?.kept).toBe(true);
  const second = box.deliver(BRAIN_OWNER, input("second", "daily"));
  box.markRead(second.id);
  box.setKept(second.id, true);
  box.deliver(BRAIN_OWNER, input("third", "daily"));
  const last = box.deliver(BRAIN_OWNER, input("fourth", "daily"));
  box.close();
  const again = reopen();
  expect(again.list().map((x) => x.id)).toEqual([last.id, second.id, first.id]);
  expect(again.deliver(BRAIN_OWNER, input("first", "daily"))).toEqual({
    id: first.id,
    duplicate: true,
  });
  expect(() => again.deliver(BRAIN_OWNER, input("first", "other"))).toThrow(/new ID/);
  expect(again.setKept(second.id, false)).toBeNull();
  expect(again.list().map((x) => x.id)).toEqual([last.id, first.id]);
});

test("full means 20 after replacement, refused sends lose nothing and can retry", () => {
  const { box } = setup();
  const read = box.deliver(BRAIN_OWNER, input("old", "read"));
  box.markRead(read.id);
  const unread = box.deliver(BRAIN_OWNER, input("new", "unread"));
  for (let n = 1; n < 20; n++) box.deliver(BRAIN_OWNER, input(String(n)));
  expect(() => box.deliver(BRAIN_OWNER, input("overflow"))).toThrow(/20 unread.*read one/);
  expect(() => box.deliver(BRAIN_OWNER, input("newer", "read"))).toThrow(/20 unread/);
  expect(box.open(read.id)).not.toBeNull();
  expect(box.deliver(BRAIN_OWNER, input("new", "unread")).duplicate).toBe(true);
  const next = box.deliver(BRAIN_OWNER, input("edition", "unread"));
  expect(box.open(unread.id)).toBeNull();
  box.markRead(next.id);
  expect(box.deliver(BRAIN_OWNER, input("overflow")).duplicate).toBe(false);
});

test("damage, unknown formats and torn writes preserve the last snapshot for recovery", () => {
  const { box, file, text, lines, reopen } = setup();
  const { id } = box.deliver(BRAIN_OWNER, input("one"));
  box.close();
  const saved = text();
  const contents = JSON.parse(saved);
  const [item] = contents.items;
  for (const bad of [
    saved.slice(0, -10),
    JSON.stringify({ ...contents, v: 2, writtenBy: "Private" }),
    JSON.stringify({ ...contents, items: [item, item] }),
    JSON.stringify({ ...contents, items: [{ ...item, page: { ...item.page, parts: [] } }] }),
    "Private".repeat(300_000),
  ]) {
    writeFileSync(file, bad);
    const broken = reopen();
    expect(() => broken.list()).toThrow(/unavailable/);
    expect(() => broken.deliver(BRAIN_OWNER, input("other"))).toThrow(/unavailable/);
    expect(text()).toBe(bad);
  }
  expect(lines).toHaveLength(5);
  expect(lines.join(" ")).not.toContain("Private");
  writeFileSync(file, saved);
  writeFileSync(file + ".tmp", "Private partial write");
  expect(reopen().open(id)?.page.title).toBe("Private report");
  expect(existsSync(file + ".tmp")).toBe(false);
});

test("failed replacement, first read and cleanup never acknowledge a failed write or leak content", () => {
  const { box, dir, file, text, lines, clock, reopen } = setup();
  const { id } = box.deliver(BRAIN_OWNER, input("one", "daily"));
  const delivered: string[] = [];
  box.onDelivery = ({ id }) => delivered.push(id);
  const old = text();
  mkdirSync(file + ".tmp");
  expect(() => box.deliver(BRAIN_OWNER, input("two", "daily"))).toThrow(/unavailable/);
  expect(delivered).toEqual([]);
  expect(() => box.markRead(id)).toThrow(/unavailable/);
  expect(box.list()[0]?.readAt).toBeNull();
  expect(text()).toBe(old);
  rmSync(file + ".tmp", { recursive: true });
  box.markRead(id);
  mkdirSync(file + ".tmp");
  clock.advance(week);
  expect(() => box.open(id)).toThrow(/unavailable/);
  expect(lines).toHaveLength(2);
  expect(lines.join(" ")).not.toContain("Private");
  rmSync(file + ".tmp", { recursive: true });
  clock.advance(60_000);
  expect(text()).not.toContain("Private");
  box.close();
  expect(reopen().list()).toEqual([]);
  expect(readdirSync(join(dir, "pages"))).toEqual(["inbox.json"]);
});

test("the largest inbox fits, never evicts kept pages or recent receipts, and recovers space", () => {
  const { box, clock, file, reopen, text } = setup();
  const args = input("first", "daily");
  args.page.title = "泳".repeat(96);
  const piece = args.page.parts[0]!;
  args.page.parts = Array.from({ length: 4 }, (_, i) => ({
    ...piece,
    id: "p" + i,
    markdown: "泳".repeat(2000),
  }));
  args.page.parts.push(piece);
  piece.markdown += "x".repeat(MAX_PAGE_BYTES - Buffer.byteLength(JSON.stringify(args.page)));
  const first = box.deliver(BRAIN_OWNER, args);
  box.close();

  // Fill the rest in one write instead of fsyncing hundreds of growing snapshots.
  const snapshot = JSON.parse(text());
  const original = snapshot.items[0];
  const digest = (i: number) => i.toString(16).padStart(64, "0");
  for (let i = 1; i < 80; i++)
    snapshot.items.push({
      ...original,
      id: randomUUID(),
      sender: "Client " + "x".repeat(40),
      request: digest(i),
      series: digest(i),
      readAt: clock.now(),
      kept: true,
    });
  snapshot.retired = Array.from({ length: 432 }, (_, i) => ({
    request: digest(i + 80),
    until: clock.now() + 1,
  }));
  writeFileSync(file, JSON.stringify(snapshot));
  const again = reopen();
  expect(again.list()).toHaveLength(80);
  expect(Buffer.byteLength(JSON.stringify(again.list()))).toBeLessThan(64_000);
  expect(again.deliver(BRAIN_OWNER, args)).toEqual({ id: first.id, duplicate: true });
  expect(() => again.deliver(BRAIN_OWNER, input("extra"))).toThrow(/Release kept/);
  const next = { ...args, requestId: "next" };
  expect(() => again.deliver(BRAIN_OWNER, next)).toThrow(/receipts/);
  expect(again.open(first.id)).not.toBeNull();
  clock.advance(1);
  expect(again.deliver(BRAIN_OWNER, next).duplicate).toBe(false);
  expect(again.list().filter((x) => x.kept)).toHaveLength(79);
  expect(statSync(file).size).toBeLessThan(2 * 1024 * 1024);
});

test("an uncertain rename disables writes until reload and preserves the new read", () => {
  const { dir, box, clock, reopen, lines } = setup();
  const { id } = box.deliver(BRAIN_OWNER, input("one"));
  box.close();
  let calls = 0;
  const failing = new PageInbox(dir, clock, (line) => lines.push(line), {
    flushDirectory: () => {
      if (++calls === 2) throw Object.assign(new Error("disk"), { code: "EIO" });
    },
  });
  expect(() => failing.markRead(id)).toThrow(/unavailable/);
  expect(() => failing.deliver(BRAIN_OWNER, input("two"))).toThrow(/unavailable/);
  expect(clock.nextTimer()).toBeUndefined();
  expect(lines.join(" ")).toContain("restart");
  const restored = reopen();
  expect(restored.open(id)?.summary.readAt).toBe(clock.now());
  restored.close();
});

test("idle cleanup rechecks the wall clock after sleep", () => {
  const { dir, box, clock, text } = setup();
  box.close();
  let offset = 0;
  const inbox = new PageInbox(dir, { now: () => clock.now() + offset, later: clock.later });
  inbox.markRead(inbox.deliver(BRAIN_OWNER, input("one")).id);
  offset = week;
  clock.advance(60_000);
  expect(text()).not.toContain("Private");
  inbox.close();
});
