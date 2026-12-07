import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir } from "./config.ts";
import { openData } from "./data.ts";
import { DocStore, TooLargeError, VersionedStore } from "./store.ts";
import { ManualClock } from "./test-kit.ts";

// Always temp dirs: never the real data or config dir.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-store-"));
  dirs.push(d);
  return d;
};

test("a document survives a reopen; the directory appears on the first write, mode 0700", () => {
  const dir = join(tempDir(), "docs");
  const a = new DocStore(dir, { maxBytes: 1024 });
  expect(a.get("reminders")).toBeUndefined();
  expect(existsSync(dir)).toBe(false);
  a.set("reminders", { items: [{ id: "r1", text: "Trash" }] });
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(a.file("reminders")).mode & 0o777).toBe(0o600);
  const b = new DocStore(dir, { maxBytes: 1024 });
  expect(b.get("reminders")).toEqual({ items: [{ id: "r1", text: "Trash" }] });
  expect(b.names()).toEqual(["reminders"]);
  expect(b.delete("reminders")).toBe(true);
  expect(b.names()).toEqual([]);
});

test("writes are atomic: no temp file stays, and a crash's leftover is cleaned on open", () => {
  const dir = tempDir();
  const docs = new DocStore(dir, { maxBytes: 1024 });
  docs.set("a", { n: 1 });
  docs.set("a", { n: 2 });
  expect(readdirSync(dir)).toEqual(["a.json"]);
  // A crash between write and rename leaves a temp file; the document is the old one.
  writeFileSync(join(dir, "a.json.0badf00d.tmp"), '{"n": 3, "half');
  const again = new DocStore(dir, { maxBytes: 1024 });
  expect(readdirSync(dir)).toEqual(["a.json"]);
  expect(again.get("a")).toEqual({ n: 2 });
});

test("the cap refuses a larger document and keeps the stored one", () => {
  const docs = new DocStore(tempDir(), { maxBytes: 64 });
  docs.set("s", { ok: true });
  expect(() => docs.set("s", { text: "x".repeat(100) })).toThrow(TooLargeError);
  expect(() => docs.set("s", { text: "x".repeat(100) })).toThrow(/more than the 64 allowed/);
  expect(docs.get("s")).toEqual({ ok: true });
});

test("a corrupt document is set aside and reported, not fatal", () => {
  const dir = tempDir();
  const lines: string[] = [];
  const docs = new DocStore(dir, { maxBytes: 1024, log: (l) => lines.push(l) });
  writeFileSync(join(dir, "broken.json"), "{ not json");
  expect(docs.get("broken")).toBeUndefined();
  expect(lines[0]).toContain("not valid JSON");
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^broken\.json\.corrupt-/);
  expect(docs.names()).toEqual([]);
  docs.set("broken", { fresh: true });
  expect(docs.get("broken")).toEqual({ fresh: true });
});

test("names are checked: no paths out of the directory", () => {
  const docs = new DocStore(tempDir(), { maxBytes: 1024 });
  for (const bad of ["../x", "a/b", "", ".hidden", "x".repeat(65)])
    expect(() => docs.set(bad, {})).toThrow(/not a document name/);
});

test("versions: each save is a new one, the newest N are kept, numbers go on", () => {
  const apps = new VersionedStore(tempDir(), { maxBytes: 1024, keep: 3 });
  expect(apps.latest("reminders")).toBeUndefined();
  for (let i = 1; i <= 5; i++) expect(apps.save("reminders", { title: `v${i}` })).toBe(i);
  expect(apps.versions("reminders")).toEqual([3, 4, 5]);
  expect(apps.latest("reminders")).toEqual({ version: 5, value: { title: "v5" } });
  expect(apps.get("reminders", 4)).toEqual({ title: "v4" });
  expect(apps.get("reminders", 1)).toBeUndefined();
  apps.save("notes", { title: "n" });
  expect(apps.names()).toEqual(["notes", "reminders"]);
  expect(apps.remove("notes")).toBe(true);
  expect(apps.names()).toEqual(["reminders"]);
  expect(() => apps.save("reminders", { big: "x".repeat(2000) })).toThrow(TooLargeError);
  expect(apps.versions("reminders")).toEqual([3, 4, 5]);
});

test("versions: a corrupt newest version falls back to the one before", () => {
  const dir = tempDir();
  const lines: string[] = [];
  const apps = new VersionedStore(dir, { maxBytes: 1024, log: (l) => lines.push(l) });
  apps.save("a", { v: 1 });
  apps.save("a", { v: 2 });
  writeFileSync(join(dir, "a", "2.json"), "garbage");
  expect(apps.latest("a")).toEqual({ version: 1, value: { v: 1 } });
  expect(lines).toHaveLength(1);
  expect(apps.save("a", { v: 3 })).toBe(2);
});

test("the data dir: flag, env, XDG data home, ~/.local/share", () => {
  expect(dataDir("/x")).toBe("/x");
  expect(dataDir(undefined, { OPENSHRIMP_DATA_DIR: "/d" })).toBe("/d");
  expect(dataDir(undefined, { XDG_DATA_HOME: "/xdg" })).toBe("/xdg/openshrimp");
  expect(dataDir(undefined, {})).toMatch(/\/\.local\/share\/openshrimp$/);
});

test("openData lays out apps, stores and schedules, and creates nothing until written", () => {
  const dir = join(tempDir(), "data");
  const data = openData(dir, { clock: new ManualClock(), timeZone: "UTC" });
  expect(existsSync(dir)).toBe(false);
  data.apps.save("reminders", { id: "reminders" });
  data.stores.set("reminders", { items: [] });
  data.schedules.add({ owner: "app:reminders", target: "fire", at: "+1h" });
  expect(readdirSync(dir).sort()).toEqual(["apps", "schedules", "stores"]);
  expect(readdirSync(join(dir, "schedules"))).toEqual(["app.reminders.json"]);
  expect(existsSync(join(dir, "apps", "reminders", "1.json"))).toBe(true);
  expect(existsSync(join(dir, "stores", "reminders.json"))).toBe(true);
  const reopened = openData(dir, { clock: new ManualClock(), timeZone: "UTC" });
  expect(reopened.schedules.list("app:reminders")).toHaveLength(1);
  expect(reopened.stores.get("reminders")).toEqual({ items: [] });
  // A store over 64 KiB is refused.
  expect(() => data.stores.set("big", { s: "x".repeat(70_000) })).toThrow(TooLargeError);
  mkdirSync(join(dir, "apps", "empty"));
  expect(reopened.apps.names()).toEqual(["reminders"]);
});
