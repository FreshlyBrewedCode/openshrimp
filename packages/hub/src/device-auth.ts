import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  formatFingerprint,
  LINK_VERSION,
  fromBase64url,
  HUB_ID_BYTES,
  KEY_BYTES,
  NONCE_BYTES,
  PLAIN_PROTOCOL_VERSION,
  SIGNATURE_BYTES,
  signInPayload,
  toBase64url,
  type Challenge,
  type Hello,
} from "@openshrimp/protocol";

/**
 * The device sign-in on the hub's side (ADR 0009; wire format and test vector in
 * packages/protocol/README.md, "Sign-in"). Transport-free: the hub calls `challenge()` when a
 * link opens and `checkSignIn()` on its `hello`.
 *
 * - A signed `hello` is checked everywhere: the signature first, then whether the key is paired.
 *   Only someone holding the private key can tell "not paired" from "bad signature", so the
 *   answer gives nothing away (and a device can show "not paired" with its fingerprint).
 * - An unsigned `hello` gets in on loopback only under `serve --dev` (the development flag:
 *   the lab's dev flow and `bun run demo`; ADR 0010, "the simulator pairs like a board"), or
 *   from a local tool that shows the hub's local key (`openshrimp voice say`); on the LAN
 *   listener only with the temporary `--lan-allow-unsigned`.
 * - Version 3 (the encrypted link, `secure-link.ts`): `hello` must be signed, over the handshake
 *   hash instead of a nonce. A signed but **unpaired** key gets in on loopback under `--dev`
 *   only, identified by its fingerprint but not as a paired device; otherwise it is
 *   `not-paired` (the simulator then pairs, #125).
 * - A key **paired by code** (`Paired.encryptedOnly`) signs in over version 3 only: on version 2
 *   it gets the same `not-paired` an unknown key gets (no downgrade to clear text), and the
 *   log names it ("desk: paired for the encrypted link; the old link is refused"). A board
 *   that forgot the hub then looks for a window and pairs again by code (same key, same name).
 * - Refusals are logged with the key's fingerprint, never the whole key.
 */

/** A failed sign-in is answered (and the connection closed) only after this long. */
export const SIGN_IN_FAIL_DELAY_MS = 1000;

/** A paired device, as the hub knows it. */
export interface Paired {
  name: string;
  key: string;
  fingerprint: string;
  /** Latest enrolment of this key, when the directory records it. */
  pairedAt?: string;
  /**
   * Its Yes counts as "a Yes on a shrimp" (loosening a setting): every paired device unless
   * `device trust <name> off` says otherwise (devices.ts `trustOf`). Absent: false (fails closed).
   */
  trusted?: boolean;
  /**
   * Paired by a flow (the typed code; `via` in its record): it has the encrypted link, so the
   * old clear-text one (version 2) is refused for its key, the way an unknown key is. A record
   * added by hand (`device add`, no `via`) keeps version 2. Absent: false.
   */
  encryptedOnly?: boolean;
  /**
   * A phone (ADR 0014; `kind: "phone"` in its record): it signs in with the owner role only. In
   * the device role its key is refused like an unknown one. Absent: a device.
   */
  phone?: boolean;
}

/** Where the hub looks up keys (the `DeviceStore`, or an in-memory one in tests). */
export interface DeviceDirectory {
  /** This hub's id: 16 bytes, fixed for its config dir. */
  readonly hubId: Uint8Array;
  lookup(key: string): Paired | null;
  /** A paired device signed in or left (for `device list`'s "last seen"). */
  seen?(key: string, at: number): void;
  /** The paired devices' names (voice's hot words). */
  names?(): string[];
}

/** Nobody paired, a random hub id: the hub's default when no store is given (tests, embedding). */
export function memoryDirectory(
  paired: { name: string; key: string; trusted?: boolean }[] = [],
): DeviceDirectory {
  const hubId = new Uint8Array(randomBytes(HUB_ID_BYTES));
  // A device given without `trusted` is a board here (the tests' devices are boards).
  const list = paired.map((p) => ({ trusted: true, ...p, fingerprint: fingerprint(p.key) }));
  return {
    hubId,
    lookup: (key) => list.find((p) => p.key === key) ?? null,
    names: () => list.map((p) => p.name),
  };
}

/** Which listener a connection came in on. */
export type Via = "loopback" | "lan";

/** Who is on the other end of a connection: what the hub logs and keeps with an answer. */
export interface DeviceIdentity {
  /** The id the device gave in `hello` (its own name for itself; not proof of anything). */
  device: string;
  /** The paired name, for a signed device; null for an unsigned one. */
  name: string | null;
  fingerprint: string | null;
  key: string | null;
  via: Via;
  /** It came over the encrypted link (protocol version 3); absent: the clear-text version 2. */
  encrypted?: true;
}

/**
 * What a device said about itself (its release, its `firmware` words), for one line of the log
 * or `device list`: control and line-breaking characters escaped (`\u{1b}`), so a shrimp cannot
 * draw on the owner's terminal or forge a log line.
 */
export const printable = (s: string): string =>
  s.replace(/[\p{Cc}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** For logs: `desk (21fe-31df-a154)` or `lab-sim-1 (unsigned)`. */
export const describeDevice = (who: DeviceIdentity): string =>
  who.name
    ? `${who.name} (${who.fingerprint})`
    : who.fingerprint
      ? `${who.device} (unpaired ${who.fingerprint})`
      : `${who.device} (unsigned)`;

/** The fingerprint of a public key (raw bytes or base64url). */
export function fingerprint(key: Uint8Array | string): string {
  const bytes = typeof key === "string" ? fromBase64url(key) : key;
  if (!bytes) throw new Error("not a base64url key");
  return formatFingerprint(createHash("sha256").update(bytes).digest());
}

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/**
 * The encodings of Ed25519's small-order points (libsodium's list, compared without the sign
 * bit, so their non-canonical spellings are caught too). A "signature" by such a key is forged
 * without any private key (R = the identity point, S = 0 verifies for every payload), and
 * `node:crypto` (Bun) accepts it. No real key is one of these, so the hub neither verifies nor
 * pairs them.
 */
const SMALL_ORDER = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
].map((h) => Buffer.from(h, "hex"));

/** A public key of small order: anyone can make signatures that verify with it. */
export function isSmallOrderKey(key: Uint8Array): boolean {
  if (key.length !== KEY_BYTES) return false;
  return SMALL_ORDER.some((p) => p.every((b, i) => (i === 31 ? key[i]! & 0x7f : key[i]) === b));
}

/**
 * Plain Ed25519 verification of `sig` over `payload` with a raw 32-byte public key. A
 * small-order key never verifies.
 */
export function verifyEd25519(payload: Uint8Array, key: Uint8Array, sig: Uint8Array): boolean {
  if (isSmallOrderKey(key)) return false;
  try {
    const pub = createPublicKey({
      key: Buffer.concat([SPKI_ED25519, key]),
      format: "der",
      type: "spki",
    });
    return verify(null, payload, pub, sig);
  } catch {
    return false;
  }
}

/** A fresh challenge for a new version 2 connection; the hub keeps `nonce` for that connection only. */
export function challenge(hubId: Uint8Array): { nonce: Uint8Array; message: Challenge } {
  const nonce = new Uint8Array(randomBytes(NONCE_BYTES));
  return {
    nonce,
    message: {
      t: "challenge",
      v: PLAIN_PROTOCOL_VERSION,
      hubId: toBase64url(hubId),
      nonce: toBase64url(nonce),
    },
  };
}

export type SignInVerdict =
  | { ok: true; who: DeviceIdentity; unsignedOnLan: boolean }
  | { ok: false; code: "sign-in" | "not-paired"; message: string; log: string };

/** Check a `hello` (its version already checked) against this connection's challenge. */
export function checkSignIn(
  /** A `hello`, or the frozen head of one (the lifeline, packages/protocol `lifeline.ts`). */
  hello: Pick<Hello, "v" | "device" | "key" | "sig">,
  ctx: {
    directory: DeviceDirectory;
    nonce: Uint8Array;
    via: Via;
    /** `--lan-allow-unsigned`: temporary, for the firmware's first link check (#34, until the pairing task (D4, to be filed)). */
    lanAllowUnsigned?: boolean;
    /** Version 3: the encrypted link; `nonce` is then the handshake hash. */
    secure?: boolean;
    /** `serve --dev`: an unsigned or unpaired device gets in on loopback. */
    dev?: boolean;
    /** The connection showed the hub's local key (a tool on this machine, `voice say`). */
    localTool?: boolean;
  },
): SignInVerdict {
  const base = {
    device: hello.device,
    via: ctx.via,
    ...(ctx.secure ? { encrypted: true as const } : {}),
  };
  if (ctx.secure && (hello.key === undefined || hello.sig === undefined))
    return {
      ok: false,
      code: "sign-in",
      message: "a version 3 hello carries key and sig (over the handshake hash)",
      log: "unsigned hello on the encrypted link",
    };
  if (hello.key === undefined && hello.sig === undefined) {
    if (ctx.via === "lan" && !ctx.lanAllowUnsigned)
      return {
        ok: false,
        code: "sign-in",
        message: "this listener lets in signed devices only: send key and sig in hello",
        log: "unsigned hello on the LAN listener",
      };
    if (ctx.via === "loopback" && !ctx.dev && !ctx.localTool)
      return {
        ok: false,
        code: "sign-in",
        message:
          "this hub lets in paired devices only: pair it (openshrimp device pair), or start the hub with --dev",
        log: "unsigned hello without --dev",
      };
    return {
      ok: true,
      who: { ...base, name: null, fingerprint: null, key: null },
      unsignedOnLan: ctx.via === "lan",
    };
  }
  const key = hello.key === undefined ? null : fromBase64url(hello.key, KEY_BYTES);
  const sig = hello.sig === undefined ? null : fromBase64url(hello.sig, SIGNATURE_BYTES);
  if (!key || !sig)
    return {
      ok: false,
      code: "sign-in",
      message: "a signed hello carries both key and sig",
      log: "hello with key or sig, not both",
    };
  const fp = fingerprint(key);
  // On the encrypted link the payload carries the link's version (3, frozen: the lifeline), not
  // `hello.v`: a shrimp of any protocol version signs in the same way (packages/protocol
  // `lifeline.ts`). On version 2 it is `hello.v`, as it always was.
  const payload = signInPayload({
    v: ctx.secure ? LINK_VERSION : hello.v,
    hubId: ctx.directory.hubId,
    nonce: ctx.nonce,
    key,
  });
  if (!verifyEd25519(payload, key, sig))
    return {
      ok: false,
      code: "sign-in",
      message: "bad signature",
      log: `bad signature for key ${fp}`,
    };
  const paired = ctx.directory.lookup(hello.key!);
  // Version 3, not paired, on loopback under --dev: in, as the unsigned simulator is (the
  // development flag). No `key`: it is not a paired device's connection (no "one key, one
  // connection", no `device remove` check), only a fingerprint for the log.
  if (!paired && ctx.secure && ctx.via === "loopback" && ctx.dev)
    return {
      ok: true,
      who: { ...base, name: null, fingerprint: fp, key: null },
      unsignedOnLan: false,
    };
  if (!paired)
    return {
      ok: false,
      code: "not-paired",
      message: `not paired: key ${fp}`,
      log: `key ${fp} is not paired (openshrimp device pair)`,
    };
  // A phone's key (ADR 0014) speaks the owner role, never the device role: refused here the way
  // an unknown key is, so a phone can't pose as a shrimp (and a shrimp's key can't be a phone).
  if (paired.phone)
    return {
      ok: false,
      code: "not-paired",
      message: `not paired: key ${fp}`,
      log: `${paired.name} is a phone: it signs in with the owner role, not as a device (key ${fp})`,
    };
  // Paired by code: the encrypted link only. The device hears exactly what an unknown key hears.
  if (paired.encryptedOnly && !ctx.secure)
    return {
      ok: false,
      code: "not-paired",
      message: `not paired: key ${fp}`,
      log: `${paired.name}: paired for the encrypted link; the old link is refused (key ${fp}; it pairs again by code: openshrimp device pair)`,
    };
  return {
    ok: true,
    who: { ...base, name: paired.name, fingerprint: paired.fingerprint, key: paired.key },
    unsignedOnLan: false,
  };
}
