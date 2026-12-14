import { z } from "zod";
import { MANIFEST_BYTES } from "./manifest.ts";
import { IMAGE_MAX_BYTES } from "./update.ts";

/**
 * The release index (`release.json`) and its signature (`release.json.sig`), format
 * `openshrimp/hub-v1` (epic #227; ADR 0015, section 6). A release on GitHub carries both; a hub
 * finds a release through GitHub's API, but trusts only this index, signed by a key it knows.
 *
 * - **The signature** is 72 bytes: the signer's key id (8 bytes: the first 8 of SHA-256 of its
 *   public key, as the firmware manifest's), then Ed25519 (64 bytes) over
 *   `"openshrimp/hub-v1\n"` followed by the index's exact bytes. The context makes a release
 *   signature unlike a firmware manifest's (`openshrimp/fw-v1`) or a device's sign-in, so a
 *   signature cannot be taken across purposes.
 * - **The bytes are checked as downloaded, then parsed** (`verifyRelease`): there is no canonical
 *   JSON to get wrong, and nothing unsigned is ever read.
 * - **Caps:** an index is at most 64 KB, and each file it names has a size cap; a hub refuses a
 *   bigger download before it reads it.
 *
 * Ed25519 here is WebCrypto's (`crypto.subtle`, async), so this module runs in the browser and in
 * Bun alike. WebCrypto accepts small-order keys, so they are refused here, as the hub and the
 * firmware do. Signing is the release tooling's (`scripts/release/sign.ts`). Test vectors:
 * `release-vectors.json` at the package's root, checked by `release.test.ts`.
 */

export const RELEASE_CONTEXT = "openshrimp/hub-v1";
/** The longest index a hub reads. */
export const RELEASE_INDEX_MAX = 64 * 1024;
export const RELEASE_KEY_ID_BYTES = 8;
export const RELEASE_SIG_BYTES = RELEASE_KEY_ID_BYTES + 64;
/** The caps of the files an index names. */
export const RELEASE_HUB_MAX = 128 * 1024 * 1024;
export const RELEASE_RUNTIME_MAX = 256 * 1024 * 1024;
export const RELEASE_CHANNELS = ["stable", "prerelease"] as const;
/** The index's and its signature's file names (a release's assets on GitHub). */
export const RELEASE_INDEX_FILE = "release.json";
export const RELEASE_SIG_FILE = "release.json.sig";
/** The names a release's own files may not take. */
export const RELEASE_RESERVED_FILES: readonly string[] = [RELEASE_INDEX_FILE, RELEASE_SIG_FILE];
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

const U32 = 0xffffffff;
/** `x.y.z` or `x.y.z-pre.N`; it fits the firmware manifest's version field (31 bytes). */
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-pre\.[1-9]\d*)?$/;
const version = z.string().max(31).regex(VERSION, "a version is x.y.z or x.y.z-pre.N");
/** A plain file name: the hub writes it into a folder of its own, so no path. */
const fileName = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, "a file name, with no path");
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "a SHA-256 in lowercase hex");
const order = z.number().int().min(1).max(U32);
const size = (max: number) => z.number().int().min(1).max(max);
/** A name like `linux-x64` or `c6-amoled-2.16`. */
const name = z
  .string()
  .max(32)
  .regex(/^[a-z0-9][a-z0-9.-]*$/, "a name in lowercase");

export const ReleaseFirmware = z.object({
  /** The image (`shrimp-firmware-<board>.bin`). */
  file: fileName,
  size: size(IMAGE_MAX_BYTES),
  sha256,
  /** Its signed 256-byte manifest (`shrimp-firmware-<board>.manifest`). */
  manifest: fileName,
  /** The release the image first shipped in, and its order: the manifest's (an image that did
   * not change keeps them). */
  firstShipped: version,
  order,
});

export const ReleaseRuntime = z.object({
  /** Bun's version, as `bun --version` says it. */
  bun: z.string().regex(/^\d+\.\d+\.\d+$/, "a Bun version is x.y.z"),
  /** Bun's official download per target (`linux-x64`), and its SHA-256: the hub hosts nothing
   * of Bun. */
  targets: z
    .record(
      name,
      z.object({
        url: z
          .string()
          .max(512)
          .regex(/^https:\/\/[^\s]+$/, "an https URL"),
        size: size(RELEASE_RUNTIME_MAX),
        sha256,
      }),
    )
    .refine((t) => Object.keys(t).length <= 16, "at most 16 targets"),
});

export const ReleaseIndex = z
  .object({
    format: z.literal(RELEASE_CONTEXT),
    version,
    /** What updates are decided by (newer, older): one past the release before, on both channels. */
    order,
    /** A pre-release index is valid only on the pre-release channel. */
    channel: z.enum(RELEASE_CHANNELS),
    /** The commit on main it was built from. */
    commit: z.string().regex(/^[0-9a-f]{40}$/, "a full commit hash"),
    /** The protocol version its hub and firmware speak (`PROTOCOL_VERSION`). */
    protocol: z.number().int().min(1).max(0xffff),
    /** The lowest order of a running hub that may update itself to this one (0: any). */
    minHubOrder: z.number().int().min(0).max(U32),
    /** The hub: one tarball for every target. */
    hub: z.object({ file: fileName, size: size(RELEASE_HUB_MAX), sha256 }),
    runtime: ReleaseRuntime,
    /** The firmware per board (`c6-amoled-2.16`). */
    firmware: z
      .record(name, ReleaseFirmware)
      .refine((f) => Object.keys(f).length <= 16, "at most 16 boards"),
  })
  .superRefine((r, ctx) => {
    // A stable release has a stable version, a pre-release a pre-release version.
    if ((r.channel === "stable") === r.version.includes("-pre."))
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message: `a ${r.channel === "stable" ? "stable release's version has no -pre.N" : "pre-release's version ends in -pre.N"}`,
      });
    // Every file a release names is a file of its own, none of them the index or its signature.
    const files = [
      ["hub", "file", r.hub.file],
      ...Object.entries(r.firmware).flatMap(([board, f]) => [
        ["firmware", board, "file", f.file],
        ["firmware", board, "manifest", f.manifest],
      ]),
    ] as [string, ...string[]][];
    const seen = new Set<string>(RELEASE_RESERVED_FILES);
    for (const path of files) {
      const file = path.pop()!;
      if (seen.has(file))
        ctx.addIssue({
          code: "custom",
          path,
          message: RELEASE_RESERVED_FILES.includes(file)
            ? `${file} is the index's own name`
            : `${file} is named twice`,
        });
      seen.add(file);
    }
  });
export type ReleaseIndex = z.infer<typeof ReleaseIndex>;
export type ReleaseFirmware = z.infer<typeof ReleaseFirmware>;

/**
 * The most a release's order may be above the newest order its reader knows (its own, the newest
 * it has seen, or for the release tools the previous release's). Honest releases count up by one,
 * across both channels; a hub and a shrimp remember the newest order and never take a lower one,
 * so an index with an order near the u32's end, signed by a leaked key, would otherwise lock out
 * every honest release after it. 10 000 is more than any gap that can happen honestly (a release
 * a day is 27 years of releases, and a hub that missed some only sees a bigger step) and still
 * leaves a leaked key over 400 000 steps short of the end.
 */
export const RELEASE_ORDER_STEP_MAX = 10_000;

/** Why `order` is too far above `known`, the newest order the reader knows (0: none), or null. */
export function orderTooFar(order: number, known: number): string | null {
  return order > known + RELEASE_ORDER_STEP_MAX
    ? `its order ${order} is more than ${RELEASE_ORDER_STEP_MAX} above the newest order known (${known}): releases count up one by one, so this is not taken`
    : null;
}

/** The firmware manifest a release names is the 256-byte `fw-v1` manifest. */
export const RELEASE_MANIFEST_BYTES = MANIFEST_BYTES;

const encoder = new TextEncoder();

/** The bytes a release signature covers: the context, a newline, then the index as it is. */
export function releaseSignedBytes(index: Uint8Array): Uint8Array {
  const head = encoder.encode(`${RELEASE_CONTEXT}\n`);
  const out = new Uint8Array(head.length + index.length);
  out.set(head, 0);
  out.set(index, head.length);
  return out;
}

/** The 72-byte signature file: the key id, then Ed25519's 64 bytes. */
export function encodeReleaseSignature(keyId: Uint8Array, signature: Uint8Array): Uint8Array {
  if (keyId.length !== RELEASE_KEY_ID_BYTES || signature.length !== 64)
    throw new Error("a release signature is an 8-byte key id and a 64-byte signature");
  const out = new Uint8Array(RELEASE_SIG_BYTES);
  out.set(keyId, 0);
  out.set(signature, RELEASE_KEY_ID_BYTES);
  return out;
}

/** A copy on an ArrayBuffer of its own, as WebCrypto takes it. */
const own = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** A key id: the first 8 bytes of SHA-256(public key), as the firmware manifest's. */
export async function releaseKeyId(pub: Uint8Array): Promise<Uint8Array> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", own(pub)));
  return d.slice(0, RELEASE_KEY_ID_BYTES);
}

/**
 * The key ids of keys that are for tests only: the release vectors' key and the firmware
 * manifest vectors' keys (their seeds are in this repository), and the firmware's TEST release
 * key (`5bb8534e5eeee865`, for development boards). A release index signed by one never
 * verifies, whatever key list it is checked with, unless the caller asks for test keys.
 */
export const TEST_KEY_IDS: readonly string[] = [
  "cda052766b40aa61", // release-vectors.json: "openshrimp/hub-v1 TEST VECTOR 01"
  "44f3c26dccf1b842", // release-vectors.json: "openshrimp/hub-v1 TEST VECTOR 02"
  "03396219237f75a6", // crates/shrimp-manifest/tests/vectors.json: "release"
  "68894d58f18f2c34", // crates/shrimp-manifest/tests/vectors.json: "hub"
  "5bb8534e5eeee865", // the firmware's TEST release key (insecure-test-release-key)
];

/**
 * Ed25519's small-order points (libsodium's list, compared without the sign bit): a "signature"
 * by such a key is forged without a private key, and WebCrypto accepts it.
 */
const SMALL_ORDER = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
];
const isSmallOrder = (key: Uint8Array) => {
  if (key.length !== 32) return false;
  const k = Uint8Array.from(key);
  k[31] = k[31]! & 0x7f;
  return SMALL_ORDER.includes(hex(k));
};

async function ed25519Verify(pub: Uint8Array, payload: Uint8Array, sig: Uint8Array) {
  if (isSmallOrder(pub)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", own(pub), { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, own(sig), own(payload));
  } catch {
    return false;
  }
}

export type ReleaseError =
  | "too-large"
  | "signature-length"
  | "unknown-key"
  | "test-key"
  | "signature"
  | "format"
  | "channel";

export type ReleaseCheck =
  | { ok: true; index: ReleaseIndex; keyId: string }
  | { ok: false; error: ReleaseError; message: string };

/** A key a hub trusts for releases: its public half, and the channels it may sign for. */
export interface ReleaseKey {
  public: Uint8Array;
  /** A pre-release key signs `prerelease` only. The hub ties each stable key to `stable` only
   * (`trustedKeys` in the hub's release-keys.ts); a list given here may name both. */
  channels: readonly ReleaseChannel[];
}

export interface VerifyOptions {
  /** Accept the test keys (`TEST_KEY_IDS`) when they are in the list: for tests only. */
  testKeys?: boolean;
}

/**
 * Checks a release index: its size, then its signature with the key its signature names (among
 * `keys`), and only then reads it; last, that this key may sign for the index's channel. The
 * message is a sentence for people.
 *
 * The index has no expiry: an old one, replayed, still verifies. It cannot make a hub go back
 * (the order decides, and a lower one is never an update), but it can hold updates back: a hub
 * compares what it finds with the newest index it has seen, not only with its own order.
 */
export async function verifyRelease(
  bytes: Uint8Array,
  sig: Uint8Array,
  keys: readonly ReleaseKey[],
  o: VerifyOptions = {},
): Promise<ReleaseCheck> {
  const fail = (error: ReleaseError, message: string): ReleaseCheck => ({
    ok: false,
    error,
    message,
  });
  if (bytes.length > RELEASE_INDEX_MAX)
    return fail(
      "too-large",
      `the release index is ${bytes.length} bytes, more than the ${RELEASE_INDEX_MAX} an index may have`,
    );
  if (sig.length !== RELEASE_SIG_BYTES)
    return fail(
      "signature-length",
      `a release signature is ${RELEASE_SIG_BYTES} bytes (a key id and Ed25519), not ${sig.length}`,
    );
  const keyId = hex(sig.subarray(0, RELEASE_KEY_ID_BYTES));
  if (TEST_KEY_IDS.includes(keyId) && !o.testKeys)
    return fail(
      "test-key",
      `the release index is signed by key ${keyId}, a test key: never trusted for a release`,
    );
  let key: ReleaseKey | null = null;
  for (const k of keys) if (hex(await releaseKeyId(k.public)) === keyId) key = k;
  if (!key)
    return fail(
      "unknown-key",
      `the release index is signed by key ${keyId}, which is not one this hub trusts`,
    );
  if (
    !(await ed25519Verify(
      key.public,
      releaseSignedBytes(bytes),
      sig.subarray(RELEASE_KEY_ID_BYTES),
    ))
  )
    return fail(
      "signature",
      `the signature by key ${keyId} does not verify: the index was changed, or it was signed for something else than an ${RELEASE_CONTEXT} index`,
    );
  let body: unknown;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    body = JSON.parse(text);
  } catch {
    return fail("format", "the release index is signed, but it is not JSON");
  }
  const twice = duplicateKey(text);
  if (twice !== null)
    return fail(
      "format",
      `the release index is signed, but it names "${twice}" twice in one object (readers could disagree on which counts)`,
    );
  const r = ReleaseIndex.safeParse(body);
  if (!r.success) {
    const i = r.error.issues[0]!;
    return fail(
      "format",
      `the release index is signed, but it is not an ${RELEASE_CONTEXT} index: ${i.path.join(".") || "the index"}: ${i.message}`,
    );
  }
  if (!key.channels.includes(r.data.channel))
    return fail(
      "channel",
      `the release index is for the ${r.data.channel} channel, which key ${keyId} may not sign for (only ${key.channels.join(" and ") || "none"})`,
    );
  return { ok: true, index: r.data, keyId };
}

/**
 * The first key named twice in one object of valid JSON text, or null. `JSON.parse` keeps the
 * last, other readers may keep the first; a signed index means one thing to every reader.
 */
export function duplicateKey(json: string): string | null {
  // Per open container: the keys seen (an object) or null (an array).
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === "{") {
      stack.push(new Set());
      expectKey = true;
    } else if (c === "[") {
      stack.push(null);
      expectKey = false;
    } else if (c === "}" || c === "]") {
      stack.pop();
      expectKey = false;
    } else if (c === ",") {
      expectKey = stack.at(-1) instanceof Set;
    } else if (c === '"') {
      let j = i + 1;
      while (json[j] !== '"') j += json[j] === "\\" ? 2 : 1;
      if (expectKey) {
        const key = JSON.parse(json.slice(i, j + 1)) as string;
        const keys = stack.at(-1)!;
        if (keys.has(key)) return key;
        keys.add(key);
        expectKey = false;
      }
      i = j;
    }
  }
  return null;
}

// ---------- a release on GitHub ----------

/**
 * Where releases are published, and how a release lays out its files there: the one place the
 * hub's check (`packages/hub/src/update/releases.ts`) and the release workflow agree on. A hub
 * uses GitHub's metadata (tags, flags, asset names) only to find a candidate; what it trusts is
 * the signed index.
 *
 * - **The tag** is `v<version>` (`v0.4.0-pre.3`); a pre-release is a GitHub pre-release, a stable
 *   release a normal one. Drafts are never read.
 * - **The assets** of a release: `release.json` and `release.json.sig`, the hub's tarball
 *   (`openshrimp-hub-<version>.tar.gz`), and per board the image and its signed manifest
 *   (`shrimp-firmware-<board>.bin`, `shrimp-firmware-<board>.manifest`). Bun is not an asset:
 *   the index names Bun's own download.
 * - **Finding the newest:** one request, without an account. The stable channel asks for
 *   GitHub's latest release (`latestReleaseUrl`: never a draft or a pre-release, however many
 *   pre-releases followed it). The pre-release channel asks for the newest `RELEASES_PER_PAGE`
 *   releases (`releasesUrl`) and takes the newest by the tag's version among those that carry an
 *   index and its signature. Either way the index is then fetched and verified, and the index's
 *   version must be the tag's: GitHub's flags only find a candidate.
 * - **Downloads** come from `releaseFileUrl` (github.com), which GitHub redirects to its
 *   storage: `RELEASE_DOWNLOAD_HOSTS` are the hosts a download may be sent to, https only.
 */
export const RELEASE_REPOSITORY = "FreshlyBrewedCode/openshrimp";
export const GITHUB_API = "https://api.github.com";
/** The releases read per check: one page, newest first. */
export const RELEASES_PER_PAGE = 30;
/** The hosts a release download may go to (github.com, and its storage it redirects to). */
export const RELEASE_DOWNLOAD_HOSTS: readonly string[] = [
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
];

/** A release's tag: `v<version>`. */
export const releaseTag = (version: string): string => `v${version}`;
/** The version a release tag names (`v0.4.0-pre.3` → `0.4.0-pre.3`), or null for any other tag. */
export const tagVersion = (tag: string): string | null =>
  tag.startsWith("v") && VERSION.test(tag.slice(1)) && tag.length <= 32 ? tag.slice(1) : null;
/** The hub's tarball in a release. */
export const hubTarballFile = (version: string): string => `openshrimp-hub-${version}.tar.gz`;
/** A board's image and its signed manifest in a release. */
export const firmwareFiles = (board: string): { image: string; manifest: string } => ({
  image: `shrimp-firmware-${board}.bin`,
  manifest: `shrimp-firmware-${board}.manifest`,
});
/** The newest releases, newest first (GitHub's REST API, no account). */
export const releasesUrl = (repo: string = RELEASE_REPOSITORY): string =>
  `${GITHUB_API}/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}`;
/** GitHub's latest release: the newest that is neither a draft nor a pre-release. */
export const latestReleaseUrl = (repo: string = RELEASE_REPOSITORY): string =>
  `${GITHUB_API}/repos/${repo}/releases/latest`;
/** Where a release's file is downloaded from. */
export const releaseFileUrl = (
  tag: string,
  file: string,
  repo: string = RELEASE_REPOSITORY,
): string => `https://github.com/${repo}/releases/download/${tag}/${file}`;
