import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDeviceMessage, parseHubMessage } from "./messages.ts";
import { toBase64url } from "./sign-in.ts";
import {
  decodeImageChunk,
  encodeImageChunk,
  IMAGE_CHUNK,
  knownReason,
  UPDATE_ORIGINS,
  UPDATE_REASONS,
  updateOrigin,
  UpdateState,
} from "./update.ts";

// The lifeline messages (ADR 0015): what the Rust core writes and reads must parse here, and the
// other way round. The core's names are read from its source, so the lists cannot drift apart.
const core = readFileSync(
  join(import.meta.dir, "../../../crates/shrimp-core/src/update.rs"),
  "utf8",
);

describe("the update messages", () => {
  test("the reasons are the core's, in its order", () => {
    const block = /reasons! \{([\s\S]*?)\n\}/.exec(core)![1]!;
    const names = [...block.matchAll(/^\s+\w+ = "([a-z-]+)",$/gm)].map((m) => m[1]);
    expect(names).toEqual([...UPDATE_REASONS]);
  });

  test("the origins are the core's", () => {
    for (const o of UPDATE_ORIGINS)
      expect(core).toContain(`Origin::${o[0]!.toUpperCase()}${o.slice(1)} => "${o}"`);
  });

  test("what the core sends parses as update-state", () => {
    const image = "ab".repeat(32);
    for (const text of [
      '{"t":"update-state","id":7,"state":"pull","offset":8192,"credit":8}',
      '{"t":"update-state","id":7,"state":"verifying"}',
      '{"t":"update-state","id":7,"state":"done"}',
      '{"t":"update-state","id":7,"state":"refused","reason":"signature"}',
      '{"t":"update-state","id":7,"state":"failed","reason":"hash"}',
      `{"t":"update-state","id":7,"state":"proven","order":31,"image":"${image}"}`,
      `{"t":"update-state","state":"rolled-back","order":31,"image":"${image}","reason":"timeout"}`,
    ]) {
      const r = parseDeviceMessage(text);
      expect(r.ok ? r.message.t : r.error).toBe("update-state");
    }
    expect(parseDeviceMessage('{"t":"update-state","id":7,"state":"pull","credit":-1}').ok).toBe(
      false,
    );
  });

  test("a newer shrimp's update-state still reads: the lifeline grows only additively", () => {
    for (const newer of [
      { t: "update-state", id: 7, state: "refused", reason: "busy", detail: "x" },
      { t: "update-state", id: 7, state: "refused", reason: "thermal" },
      { t: "update-state", id: 7, state: "pull", offset: 0, credit: 16 },
      { t: "update-state", id: 7, state: "resting" },
    ]) {
      expect(UpdateState.safeParse(newer).success).toBe(true);
      expect(parseDeviceMessage(JSON.stringify(newer)).ok).toBe(true);
    }
    expect(knownReason("thermal")).toBeNull();
    expect(knownReason("gap")).toBe("gap");
  });

  test("the offer and the cancel as the core reads them", () => {
    const manifest = toBase64url(new Uint8Array(256));
    for (const origin of UPDATE_ORIGINS)
      expect(parseHubMessage(JSON.stringify({ t: "update", id: 1, manifest, origin })).ok).toBe(
        true,
      );
    expect(
      parseHubMessage(JSON.stringify({ t: "update", id: 0, manifest, origin: "owner" })).ok,
    ).toBe(false);
    expect(
      parseHubMessage(JSON.stringify({ t: "update", id: 1, manifest: "AAAA", origin: "owner" })).ok,
    ).toBe(false);
    // A newer hub's offer still reads (another field, another origin); a device takes an origin
    // it does not know as `auto`, never as more.
    expect(
      parseHubMessage(
        JSON.stringify({ t: "update", id: 1, manifest, origin: "later", downgrade: true }),
      ).ok,
    ).toBe(true);
    expect(updateOrigin("later")).toBe("auto");
    expect(updateOrigin("owner")).toBe("owner");
    expect(parseHubMessage('{"t":"update-cancel","id":7}').ok).toBe(true);
  });

  test("an image chunk: 0x02, the id, the offset, up to 4096 bytes", () => {
    const data = new Uint8Array([1, 2, 3]);
    const f = encodeImageChunk(0xfffffffe, 8192, data);
    expect([...f.subarray(0, 9)]).toEqual([IMAGE_CHUNK, 0xfe, 0xff, 0xff, 0xff, 0, 0x20, 0, 0]);
    expect(decodeImageChunk(f)).toEqual({ id: 0xfffffffe, offset: 8192, data });
    expect(decodeImageChunk(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(decodeImageChunk(new Uint8Array([2, 0]))).toBeNull();
    expect(() => encodeImageChunk(1, 0, new Uint8Array(4097))).toThrow();
  });
});
