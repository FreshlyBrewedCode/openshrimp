import { describe, expect, test } from "bun:test";
import {
  decodeJoinCode,
  encodeJoinCode,
  enrolUrl,
  JOIN_SECRET_BYTES,
  joinLink,
  linkUrl,
  OWNER_OPS,
  parseJoin,
  parseOwnerMessage,
  parsePairingAddress,
} from "./owner.ts";
import { toBase64url } from "./sign-in.ts";

const secret = Uint8Array.from({ length: JOIN_SECRET_BYTES }, (_, i) => i * 17 + 3);
const hubId = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);

describe("the enrolment secret as a code to type", () => {
  test("26 characters of Crockford base32 in groups of four, round trip", () => {
    const code = encodeJoinCode(secret);
    expect(code).toMatch(
      /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}-[0-9A-HJKMNP-TV-Z]{2}$/,
    );
    expect(decodeJoinCode(code)).toEqual(secret);
    for (let i = 0; i < 200; i++) {
      const s = crypto.getRandomValues(new Uint8Array(JOIN_SECRET_BYTES));
      expect(decodeJoinCode(encodeJoinCode(s))).toEqual(s);
    }
  });

  test("forgiving to type: case, spaces, dashes, I/L as 1, O as 0", () => {
    const code = encodeJoinCode(new Uint8Array(JOIN_SECRET_BYTES));
    expect(code).toBe("0000-0000-0000-0000-0000-0000-00");
    expect(decodeJoinCode("oooo oooo OOOO-0000 0000 0000 00")).toEqual(new Uint8Array(16));
    const ones = encodeJoinCode(new Uint8Array(16).fill(0x08)).toLowerCase().replace(/1/g, "l");
    expect(decodeJoinCode(ones)).toEqual(new Uint8Array(16).fill(0x08));
  });

  test("one spelling per secret: too short, too long, a letter outside the alphabet, stray bits", () => {
    const code = encodeJoinCode(secret).replace(/-/g, "");
    expect(decodeJoinCode(code.slice(1))).toBeNull();
    expect(decodeJoinCode(`${code}0`)).toBeNull();
    expect(decodeJoinCode(`U${code.slice(1)}`)).toBeNull();
    // The last character carries 3 bits of the secret and 2 zero bits.
    const last = code.at(-1)!;
    const flipped = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[
      "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(last) ^ 1
    ]!;
    expect(decodeJoinCode(code.slice(0, -1) + flipped)).toBeNull();
  });
});

describe("the enrolment link", () => {
  test("the secret and the hub's id in the fragment of the app's address; nothing else", () => {
    const link = joinLink("https://hub.example.ts.net/", secret, hubId);
    expect(link).toBe(
      `https://hub.example.ts.net/app/#join=${toBase64url(secret)}&hub=${toBase64url(hubId)}`,
    );
    expect(parseJoin(link)).toEqual({ secret, hubId, origin: "https://hub.example.ts.net" });
    expect(parseJoin(`#join=${toBase64url(secret)}`)).toEqual({ secret });
    expect(parseJoin(encodeJoinCode(secret))).toEqual({ secret });
  });

  test("anything else is not an enrolment", () => {
    for (const bad of [
      "",
      "https://hub.example/app/",
      "https://hub.example/app/#join=short",
      `https://hub.example/app/#join=${toBase64url(secret)}&hub=bad`,
      `javascript:alert(1)#join=${toBase64url(secret)}`,
    ])
      expect(parseJoin(bad)).toBeNull();
  });

  test("where a phone connects and enrols", () => {
    expect(linkUrl("https://hub.example.ts.net")).toBe("wss://hub.example.ts.net/device?v=3");
    expect(linkUrl("http://127.0.0.1:7976")).toBe("ws://127.0.0.1:7976/device?v=3");
    expect(enrolUrl("https://hub.example.ts.net:8447")).toBe(
      "wss://hub.example.ts.net:8447/device?v=3&join",
    );
  });
});

describe("the pairing address (a shrimp's QR code)", () => {
  test("parsed exactly as the crate writes it", () => {
    const key = new Uint8Array(32).fill(1);
    const s = new Uint8Array(16).fill(2);
    const a = `openshrimp:pair?v=1&k=${toBase64url(key)}&s=${toBase64url(s)}`;
    expect(a.length).toBe(90);
    expect(parsePairingAddress(a)).toEqual({ key, secret: s });
    expect(parsePairingAddress(`${a}&x=1`)).toBeNull();
    expect(parsePairingAddress(a.replace("v=1", "v=2"))).toBeNull();
  });
});

describe("owner messages", () => {
  const sig = toBase64url(new Uint8Array(64));
  const key = toBase64url(new Uint8Array(32).fill(9));

  test("owner-hello and each request parse; extra fields are refused", () => {
    const pageId = crypto.randomUUID();
    const watchId = crypto.randomUUID();
    const tap = {
      op: "page-set-row",
      pageId,
      watchId,
      partId: "list",
      rowId: crypto.randomUUID(),
      revision: 1,
      done: true,
    };
    const P256 = toBase64url(new Uint8Array(65).fill(4));
    const AUTH = toBase64url(new Uint8Array(16).fill(7));
    expect(
      parseOwnerMessage(
        JSON.stringify({ t: "owner-hello", v: 3, owner: 1, app: "openshrimp-app/1", key, sig }),
      ).ok,
    ).toBe(true);
    const ok = [
      { op: "subscribe", topics: ["hub", "asks", "screen:desk", "pages"] },
      { op: "page-watch", pageId },
      { op: "page-unwatch", pageId, watchId },
      tap,
      { op: "page-open", pageId },
      { op: "page-read", pageId },
      { op: "page-keep", pageId, kept: false },
      { op: "unsubscribe", topics: ["screen:desk"] },
      { op: "answer", ask: "widget:w-1", value: "yes" },
      { op: "answer", ask: "talk:a1", value: "yes", rev: 41 },
      { op: "set-approval", connection: "mail", tool: "send", mode: "runs" },
      { op: "set-app", app: "reminders", on: false },
      { op: "forget-shrimp", shrimp: "desk" },
      { op: "networks", shrimp: "desk", action: { kind: "enable" } },
      { op: "pair-open" },
      { op: "pair-submit", session: "pair-1", proof: { kind: "code", code: "481516" } },
      {
        op: "pair-submit",
        session: "pair-1",
        proof: { kind: "qr", address: "openshrimp:pair?v=1" },
      },
      { op: "pair-close", session: "pair-1" },
      { op: "hand-over", shrimp: "desk" },
      { op: "sign-in-start", connection: "mail" },
      { op: "sign-in-finish", attempt: "a", address: "http://127.0.0.1/oauth/callback?code=1" },
      { op: "sign-in-cancel", attempt: "a" },
      { op: "set-role", role: "assistant", provider: "claude-code", model: "opus" },
      { op: "set-headlines", source: "first-line", style: "Name the kind of session first." },
      { op: "set-playback", enabled: true, language: "de", voice: "kerstin" },
      { op: "updates-check" },
      { op: "updates-settings", channel: "prerelease", at: null, check: true, automatic: false },
      { op: "updates-start", version: "0.4.0-pre.2" },
      { op: "updates-later", version: "0.4.0-pre.2" },
      { op: "updates-cancel" },
      { op: "push-key" },
      {
        op: "push-subscribe",
        endpoint: "https://web.push.apple.com/abc",
        p256dh: P256,
        auth: AUTH,
        preview: false,
      },
      { op: "push-reduce", channels: "pages", preview: false, rev: crypto.randomUUID() },
      { op: "push-unsubscribe" },
      { op: "push-test" },
    ];
    for (const r of ok)
      expect(parseOwnerMessage(JSON.stringify({ t: "req", id: 1, ...r })).ok).toBe(true);
    // Every op once (pair-submit twice above, for both proofs).
    expect(new Set(ok.map((r) => r.op))).toEqual(new Set(OWNER_OPS));
    for (const bad of [
      { op: "answer", ask: "a", value: "yes", extra: 1 },
      { op: "answer", ask: "a", value: "yes", rev: -1 },
      { op: "answer", ask: "a", value: "yes", rev: 1.5 },
      { op: "subscribe", topics: ["secrets"] },
      { op: "page-open", pageId: "../test" },
      { op: "page-read", pageId, readAt: 0 },
      { op: "page-keep", pageId, kept: "false" },
      { op: "page-keep", pageId },
      { op: "page-watch", pageId, watchId },
      { op: "page-unwatch", pageId },
      { ...tap, resourceId: crypto.randomUUID() },
      { ...tap, done: "toggle" },
      { ...tap, watchId: null },
      { ...tap, partId: "../list" },
      { ...tap, revision: 0 },
      { ...tap, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...tap, op: "page-cancel" },
      { op: "pair-submit", session: "p", proof: { kind: "code", code: "12345" } },
      { op: "connection-add", url: "https://x" },
      { op: "set-approval", connection: "mail", tool: "send", mode: "always" },
      // Headlines: the three sources, a style of at most 300 characters (#213).
      { op: "set-headlines", source: "all" },
      { op: "set-headlines", style: "x".repeat(301) },
      // Spoken replies: a voice speaks its own language; always the whole choice.
      { op: "set-playback", enabled: true, language: "en", voice: "thorsten" },
      { op: "set-playback", enabled: true, language: "de", voice: "norman" },
      { op: "set-playback", enabled: true },
      // The Yes names the release it was given for.
      { op: "updates-start" },
      { op: "updates-cancel", version: "0.4.0" },
      { op: "push-reduce", channels: "both", preview: false },
      { op: "push-reduce", channels: "none", preview: false, rev: crypto.randomUUID() },
      { op: "push-unsubscribe", rev: "" },
      // A subscription is whole: both keys, of their lengths, and the preview said.
      {
        op: "push-subscribe",
        endpoint: "https://web.push.apple.com/a",
        p256dh: P256,
        auth: AUTH,
      },
      {
        op: "push-subscribe",
        endpoint: "https://x",
        p256dh: AUTH,
        auth: AUTH,
        preview: true,
      },
      {
        op: "push-subscribe",
        endpoint: "x".repeat(1025),
        p256dh: P256,
        auth: AUTH,
        preview: true,
      },
    ])
      expect(parseOwnerMessage(JSON.stringify({ t: "req", id: 1, ...bad })).ok).toBe(false);
    expect(parseOwnerMessage("x".repeat(17 * 1024)).ok).toBe(false);
  });
});
