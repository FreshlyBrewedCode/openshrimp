import { describe, expect, test } from "bun:test";
import frozen from "../lifeline.frozen.json";
import {
  frozenSchemas,
  fullySpoken,
  LIFELINE_MESSAGES,
  LIFELINE_VERSION,
  LINK_VERSION,
  OLDEST_FULL_VERSION,
} from "./lifeline.ts";
import { MANIFEST_BYTES, MANIFEST_CONTEXT, MANIFEST_SIGNED_BYTES } from "./manifest.ts";
import { HelloHead, parseDeviceMessage, parseHubMessage, PROTOCOL_VERSION } from "./messages.ts";
import { SIGN_IN_CONTEXT, SIGN_IN_PAYLOAD_BYTES } from "./sign-in.ts";
import { IMAGE_CHUNK, IMAGE_CHUNK_BYTES, IMAGE_CHUNK_HEADER_BYTES } from "./update.ts";

// The frozen lifeline core (ADR 0015, open point 4: its recommendation, not decided by the user).
// `lifeline.frozen.json` is the record of what was frozen. When this test fails, a change touched
// a field that a shrimp on another protocol version needs to be updated at all: put the change
// beside the frozen field (a new optional field, a new message), never in its place. The Rust
// core reads the same file (`crates/shrimp-core/src/protocol.rs`, `the_frozen_lifeline_reads`).

const FROZEN_CHANGED =
  "a frozen lifeline message changed (packages/protocol/lifeline.frozen.json): add beside it, never change it";

describe("the frozen lifeline core", () => {
  test("every frozen message keeps its frozen fields and its required list", () => {
    const now = frozenSchemas();
    expect(Object.keys(now).sort(), FROZEN_CHANGED).toEqual(Object.keys(frozen.messages).sort());
    for (const [t, was] of Object.entries(frozen.messages)) {
      const is = now[t]!;
      expect(is.required, `${t}: ${FROZEN_CHANGED}`).toEqual(was.required);
      expect(is.properties, `${t}: ${FROZEN_CHANGED}`).toEqual(was.properties);
    }
  });

  test("the link, the sign-in, the chunk and the manifest stay as they were frozen", () => {
    expect(frozen.link).toEqual({ version: LINK_VERSION, frame1Byte: LINK_VERSION });
    expect(frozen.signIn).toEqual({
      context: SIGN_IN_CONTEXT,
      payloadBytes: SIGN_IN_PAYLOAD_BYTES,
      version: LINK_VERSION,
    });
    expect(frozen.lifeline).toBe(LIFELINE_VERSION);
    expect(frozen.imageChunk).toEqual({
      kind: IMAGE_CHUNK,
      headerBytes: IMAGE_CHUNK_HEADER_BYTES,
      maxData: IMAGE_CHUNK_BYTES,
    });
    expect(frozen.manifest).toEqual({
      context: MANIFEST_CONTEXT,
      bytes: MANIFEST_BYTES,
      signedBytes: MANIFEST_SIGNED_BYTES,
    });
  });

  test("every reader is lenient: the frozen vectors read, with a field nobody knows yet", () => {
    for (const v of frozen.vectors) {
      const m = LIFELINE_MESSAGES[v.t as keyof typeof LIFELINE_MESSAGES];
      expect(m, v.t).toBeDefined();
      expect(m.schema.safeParse(v).success, JSON.stringify(v)).toBe(true);
      // Through the transport's own parsers too (the hub's and the simulator's).
      if (v.t === "hub" || v.t === "hello") continue;
      const text = JSON.stringify(v);
      const r = m.from === "hub" ? parseHubMessage(text) : parseDeviceMessage(text);
      expect(r.ok, `${text}: ${r.ok ? "" : r.error}`).toBe(true);
    }
  });

  test("a hello of any version reads its head, also with fields this hub does not know", () => {
    const h = frozen.vectors.find((v) => v.t === "hello")!;
    const r = HelloHead.safeParse({ ...h, v: 42, profile: "round-466", newer: { a: 1 } });
    expect(r.success).toBe(true);
    expect(parseDeviceMessage(JSON.stringify(h)).ok).toBe(false); // the full hello is strict
  });
});

describe("versions", () => {
  test("the hub serves N and N−1 fully, nothing else", () => {
    expect(OLDEST_FULL_VERSION).toBe(PROTOCOL_VERSION - 1);
    expect(fullySpoken(PROTOCOL_VERSION)).toBe(true);
    expect(fullySpoken(PROTOCOL_VERSION - 1)).toBe(true);
    expect(fullySpoken(PROTOCOL_VERSION - 2)).toBe(false);
    expect(fullySpoken(PROTOCOL_VERSION + 1)).toBe(false);
  });
});
