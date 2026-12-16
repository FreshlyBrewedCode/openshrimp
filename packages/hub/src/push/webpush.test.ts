import { describe, expect, test } from "bun:test";
import { fromBase64url, toBase64url } from "@openshrimp/protocol";
import {
  decryptPayload,
  encryptPayload,
  isP256Public,
  MAX_PLAINTEXT,
  newP256Pair,
  p256PairFrom,
  vapidAuthorization,
  verifyVapid,
} from "./webpush.ts";

const b = (s: string) => fromBase64url(s.replace(/\s+/g, ""))!;

// RFC 8291, Appendix A (and section 5): the example's inputs and its result.
const RFC = {
  plaintext: b("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
  asPublic: b(`BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg
      Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8`),
  asPrivate: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
  uaPublic: b(`BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-
      JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4`),
  uaPrivate: b("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"),
  salt: b("DGv6ra1nlYgDCS1FRnbzlw"),
  auth: b("BTBZMqHH6r4Tts7J_aSIgg"),
  header: b(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z 9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
   mlMoZIIgDll6e3vCYLocInmYWAmS6Tlz AC8wEqKK6PBru3jl7A8`),
  ciphertext: b(`8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd irN6GcG7sFz1y1sqLgVi1VhjVkHsUoEs
   bI_0LpXMuGvnzQ`),
};

describe("RFC 8291 encryption", () => {
  test("the keys of Appendix A belong together", () => {
    expect(toBase64url(p256PairFrom(RFC.asPrivate).pub)).toBe(toBase64url(RFC.asPublic));
    expect(toBase64url(p256PairFrom(RFC.uaPrivate).pub)).toBe(toBase64url(RFC.uaPublic));
  });

  test("encrypts the RFC's example to the RFC's bytes", async () => {
    const body = await encryptPayload({
      uaPublic: RFC.uaPublic,
      authSecret: RFC.auth,
      plaintext: RFC.plaintext,
      fixed: { asKey: p256PairFrom(RFC.asPrivate), salt: RFC.salt },
    });
    expect(toBase64url(body.slice(0, 86))).toBe(toBase64url(RFC.header));
    expect(toBase64url(body.slice(86))).toBe(toBase64url(RFC.ciphertext));
  });

  test("the RFC's message opens with the user agent's key", async () => {
    const body = new Uint8Array([...RFC.header, ...RFC.ciphertext]);
    const pt = await decryptPayload(body, p256PairFrom(RFC.uaPrivate), RFC.auth);
    expect(new TextDecoder().decode(pt)).toBe("When I grow up, I want to be a watermelon");
  });

  test("padding hides the length, and round-trips", async () => {
    const ua = newP256Pair();
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const short = await encryptPayload({
      uaPublic: ua.pub,
      authSecret: auth,
      plaintext: new TextEncoder().encode("hi"),
      padTo: 1024,
    });
    const long = await encryptPayload({
      uaPublic: ua.pub,
      authSecret: auth,
      plaintext: new TextEncoder().encode("x".repeat(900)),
      padTo: 1024,
    });
    expect(short.length).toBe(long.length);
    expect(new TextDecoder().decode(await decryptPayload(short, ua, auth))).toBe("hi");
  });

  test("refuses what does not fit one record, and keys that are not P-256", async () => {
    const ua = newP256Pair();
    const auth = new Uint8Array(16);
    await expect(
      encryptPayload({
        uaPublic: ua.pub,
        authSecret: auth,
        plaintext: new Uint8Array(MAX_PLAINTEXT + 1),
      }),
    ).rejects.toThrow("at most");
    expect(await isP256Public(ua.pub)).toBe(true);
    const off = ua.pub.slice();
    off[64] = off[64]! ^ 1; // no longer on the curve
    expect(await isP256Public(off)).toBe(false);
    expect(await isP256Public(new Uint8Array(65))).toBe(false);
  });
});

describe("VAPID (RFC 8292)", () => {
  test("a header a push service accepts: aud is the endpoint's origin, sub and exp set", async () => {
    const key = newP256Pair();
    const endpoint = "https://web.push.apple.com/QGuQyavXutnMtm1"; // invented
    const h = await vapidAuthorization({
      endpoint,
      key,
      sub: "https://example.org/",
      nowS: 1_000_000,
    });
    expect(h).toStartWith("vapid t=");
    const v = await verifyVapid(h, endpoint, 1_000_000);
    expect(v).toEqual({
      ok: true,
      key: toBase64url(key.pub),
      sub: "https://example.org/",
    });
    expect((await verifyVapid(h, "https://fcm.googleapis.com/x", 1_000_000)).ok).toBe(false);
    expect((await verifyVapid(h, endpoint, 1_000_000 + 13 * 3600)).ok).toBe(false);
    const other = newP256Pair();
    const forged = h.replace(/k=[\w-]+$/, `k=${toBase64url(other.pub)}`);
    expect((await verifyVapid(forged, endpoint, 1_000_000)).ok).toBe(false);
  });
});
