import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "./devices.ts";
import { deviceKey } from "./test-kit.ts";

// Who writes what: `devices.json` only by the CLI (`add` / `remove`), `devices-seen.json` only by
// the hub. Two store objects on one dir stand for the CLI and the running hub.

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-devices-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const cli = new DeviceStore(dir);
  const hub = new DeviceStore(dir);
  return { dir, cli, hub };
}

const read = (file: string) => readFileSync(file, "utf8");
const desk = deviceKey();
const lamp = deviceKey();
const AT = Date.now() + 60_000; // after any `added` made by these tests

/** Run `during` once the hub has read `devices.json` and is about to write its own file. */
function interleave(hub: DeviceStore, during: () => void) {
  const inner = hub as unknown as { readSeen: () => Record<string, string> };
  const real = inner.readSeen.bind(hub);
  inner.readSeen = () => {
    const seen = real();
    inner.readSeen = real;
    during();
    return seen;
  };
}

describe("last seen lives in the hub's own file", () => {
  test("the hub's seen() never writes devices.json", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    const before = read(cli.file);
    const mtime = statSync(cli.file).mtimeMs;
    hub.seen(desk.key, AT);
    expect(read(cli.file)).toBe(before);
    expect(statSync(cli.file).mtimeMs).toBe(mtime);
    expect(statSync(hub.seenFile).mode & 0o777).toBe(0o600);
  });

  test("a removal during a connect or disconnect stays removed", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    cli.add("lamp", lamp.key);
    // Another device signs in while `device remove desk` happens right after the hub read the list.
    interleave(hub, () => cli.remove("desk"));
    hub.seen(lamp.key, AT);
    expect(cli.list().map((d) => d.name)).toEqual(["lamp"]);
    expect(JSON.parse(read(cli.file)).devices.map((d: { name: string }) => d.name)).toEqual([
      "lamp",
    ]);
    expect(hub.lookup(desk.key)).toBeNull();
    // The removed device itself disconnecting afterwards (the hub closes its link) changes nothing.
    hub.seen(desk.key, AT);
    expect(cli.list().map((d) => d.name)).toEqual(["lamp"]);
    expect(Object.keys(JSON.parse(read(hub.seenFile)).seen)).toEqual([lamp.key]);
  });

  test("an add during a connect or disconnect is kept", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    interleave(hub, () => cli.add("lamp", lamp.key));
    hub.seen(desk.key, AT);
    expect(cli.list().map((d) => d.name)).toEqual(["desk", "lamp"]);
    expect(hub.lookup(lamp.key)).toMatchObject({ name: "lamp" });
  });

  test("device list shows last seen, merged from both files", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    cli.add("lamp", lamp.key);
    expect(cli.list().map((d) => d.lastSeen)).toEqual([null, null]);
    hub.seen(desk.key, Date.UTC(2999, 11, 7, 10));
    expect(cli.list()).toEqual([
      expect.objectContaining({ name: "desk", lastSeen: "2999-12-07T10:00:00.000Z" }),
      expect.objectContaining({ name: "lamp", lastSeen: null }),
    ]);
  });

  test("an old devices.json that still has lastSeen is read; the newer time wins", () => {
    const { dir, cli, hub } = setup();
    const record = (k: ReturnType<typeof deviceKey>, name: string, lastSeen: string | null) => ({
      name,
      key: k.key,
      fingerprint: k.fingerprint,
      added: "2026-12-01T00:00:00.000Z",
      lastSeen,
    });
    writeFileSync(
      join(dir, "devices.json"),
      JSON.stringify({
        version: 1,
        devices: [
          record(desk, "desk", "2026-12-05T08:00:00.000Z"),
          record(lamp, "lamp", "2026-12-05T09:00:00.000Z"),
        ],
      }),
    );
    expect(cli.list().map((d) => d.lastSeen)).toEqual([
      "2026-12-05T08:00:00.000Z",
      "2026-12-05T09:00:00.000Z",
    ]);
    hub.seen(desk.key, Date.UTC(2026, 11, 6, 12));
    expect(cli.list().map((d) => d.lastSeen)).toEqual([
      "2026-12-06T12:00:00.000Z",
      "2026-12-05T09:00:00.000Z",
    ]);
    // `remove` of one keeps the other's old time (it rewrites the file but loses nothing).
    cli.remove("desk");
    expect(cli.list().map((d) => [d.name, d.lastSeen])).toEqual([
      ["lamp", "2026-12-05T09:00:00.000Z"],
    ]);
  });

  test("a missing or corrupt devices-seen.json is no problem", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    expect(cli.list()[0]!.lastSeen).toBeNull(); // missing
    writeFileSync(hub.seenFile, "{ not json");
    expect(cli.list()[0]!.lastSeen).toBeNull(); // corrupt
    writeFileSync(hub.seenFile, JSON.stringify({ version: 2, seen: 5 }));
    expect(cli.list()[0]!.lastSeen).toBeNull(); // wrong shape
    hub.seen(desk.key, AT); // and the hub replaces it
    expect(cli.list()[0]!.lastSeen).toBe(new Date(AT).toISOString());
  });

  test("entries for unknown devices are dropped, and a time from an earlier pairing is ignored", () => {
    const { cli, hub } = setup();
    cli.add("desk", desk.key);
    hub.seen(lamp.key, AT); // never paired: nothing is written
    expect(existsSync(hub.seenFile)).toBe(false);
    hub.seen(desk.key, Date.UTC(2020, 0, 1)); // an old time
    // A stray entry (say, written before `device remove lamp`) is pruned by the next write.
    writeFileSync(
      hub.seenFile,
      JSON.stringify({ version: 1, seen: { [lamp.key]: new Date(AT).toISOString() } }),
    );
    hub.seen(desk.key, AT);
    expect(JSON.parse(read(hub.seenFile)).seen).toEqual({ [desk.key]: new Date(AT).toISOString() });
    // `desk` is removed and added again later: its old time does not come back.
    cli.remove("desk");
    cli.add("desk", desk.key, new Date(AT + 1000));
    expect(cli.list()[0]!.lastSeen).toBeNull();
  });
});
