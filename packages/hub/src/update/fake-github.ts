import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import {
  CHIP_C6,
  encodeReleaseSignature,
  firmwareFiles,
  hubTarballFile,
  RELEASE_INDEX_FILE,
  RELEASE_REPOSITORY,
  RELEASE_SIG_FILE,
  releaseSignedBytes,
  releaseTag,
  type ReleaseChannel,
  type ReleaseIndex,
} from "@openshrimp/protocol";
import { buildTestImage, checkImage } from "./image.ts";
import { keyIdOf, manifestFor, publicKeyOf, signManifest } from "./manifest.ts";

/**
 * Tests only: release keys made for the test (never the protocol's TEST keys, which
 * `verifyRelease` refuses), releases signed with them, and a fake GitHub behind a `fetch`: the
 * API's latest release and its list of releases (one page of `per_page`, each with an ETag), the
 * download address and its redirect to GitHub's storage. No network: every request is answered
 * here, and counted.
 */

export interface FixtureKey {
  seed: Uint8Array;
  public: Uint8Array;
  id: string;
}

export function fixtureKey(): FixtureKey {
  const seed = new Uint8Array(randomBytes(32));
  const pub = publicKeyOf(seed);
  return { seed, public: pub, id: Buffer.from(keyIdOf(pub)).toString("hex") };
}

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/** `release.json.sig` for these bytes. */
export function signIndex(bytes: Uint8Array, key: FixtureKey): Uint8Array {
  const priv = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, key.seed]),
    format: "der",
    type: "pkcs8",
  });
  return encodeReleaseSignature(
    keyIdOf(key.public),
    new Uint8Array(sign(null, releaseSignedBytes(bytes), priv)),
  );
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A release's files: the index (signed by `key`), its signature, the tarball, the firmware. */
export function makeRelease(o: {
  version: string;
  order: number;
  channel?: ReleaseChannel;
  key: FixtureKey;
  /** A channel can keep a different first release and order for each chip. */
  images?: { chip: number; version: string; order: number }[];
  /** Change the index after it is built (a test of what is refused). */
  edit?: (index: Record<string, unknown>) => void;
  /** The hub's tarball (default: a few bytes that are not one). */
  tarball?: Uint8Array;
  /** Bun for linux-x64 as the index names it (default: a made-up entry). */
  runtime?: { url: string; bytes: Uint8Array; bun?: string };
  /** The files actually served, when they should differ from what the index says (tampered). */
  served?: Record<string, Uint8Array>;
}): Record<string, Uint8Array> {
  const channel = o.channel ?? (o.version.includes("-pre.") ? "prerelease" : "stable");
  const tarball = o.tarball ?? new TextEncoder().encode(`the hub ${o.version}, packed`);
  const firmware: ReleaseIndex["firmware"] = {};
  const files: Record<string, Uint8Array> = {};
  for (const { chip, version, order } of o.images ?? [
    { chip: CHIP_C6, version: o.version, order: o.order },
  ]) {
    const image = buildTestImage({ chip, body: new TextEncoder().encode(`firmware ${version}`) });
    const checked = checkImage(image);
    if (!checked.ok) throw new Error(checked.error);
    const fields = manifestFor(checked.image, { version, order });
    if (!fields.ok) throw new Error(fields.error);
    const { board } = fields.fields;
    const fw = firmwareFiles(board);
    files[fw.image] = image;
    files[fw.manifest] = signManifest(fields.fields, o.key.seed);
    firmware[board] = {
      file: fw.image,
      size: image.length,
      sha256: sha(image),
      manifest: fw.manifest,
      firstShipped: version,
      order,
    };
  }
  const index: Record<string, unknown> = {
    format: "openshrimp/hub-v1",
    version: o.version,
    order: o.order,
    channel,
    commit: "c0ffee".padEnd(40, "0"),
    protocol: 3,
    minHubOrder: 0,
    hub: { file: hubTarballFile(o.version), size: tarball.length, sha256: sha(tarball) },
    runtime: {
      bun: o.runtime?.bun ?? "1.4.2",
      targets: {
        "linux-x64": o.runtime
          ? { url: o.runtime.url, size: o.runtime.bytes.length, sha256: sha(o.runtime.bytes) }
          : {
              url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip",
              size: 1000,
              sha256: "a".repeat(64),
            },
      },
    },
    firmware,
  };
  o.edit?.(index);
  const bytes = new TextEncoder().encode(JSON.stringify(index, null, 2));
  return {
    [RELEASE_INDEX_FILE]: bytes,
    [RELEASE_SIG_FILE]: signIndex(bytes, o.key),
    [hubTarballFile(o.version)]: tarball,
    ...files,
    ...o.served,
  };
}

export interface FakeRelease {
  version: string;
  prerelease: boolean;
  draft?: boolean;
  files: Record<string, Uint8Array>;
  /** The sizes the API lists, when they should differ from the files' (a lie). */
  listed?: Record<string, number>;
}

const STORAGE = "https://objects.githubusercontent.com/fake";

export class FakeGitHub {
  /** Newest first, as GitHub lists them. */
  releases: FakeRelease[] = [];
  /** Every URL asked for, in order (redirects included). */
  readonly requests: string[] = [];
  /** No answer at all (the network is down). */
  down = false;
  /** The API answers this status instead of the list (403: the rate limit). */
  apiStatus: number | null = null;
  /** Conditional requests answered 304. */
  notModified = 0;
  /**
   * The release GitHub calls latest, by version (a maintainer can mark one by hand, rightly or
   * not); by default the newest that is neither a draft nor a pre-release, as GitHub picks it.
   */
  latest: string | null = null;

  readonly repo = RELEASE_REPOSITORY;
  /** Files at other addresses (Bun's own download, `https://github.com/oven-sh/…`). */
  readonly elsewhere: Record<string, Uint8Array> = {};

  add(r: FakeRelease) {
    this.releases.unshift(r);
  }

  /** The requests for a release's big files (the tarball, an image): never in a check. */
  get bigRequests(): string[] {
    return this.requests.filter((u) => /\.(tar\.gz|bin|zip)$/.test(u));
  }

  private json(r: FakeRelease) {
    return {
      tag_name: releaseTag(r.version),
      name: releaseTag(r.version),
      draft: r.draft === true,
      prerelease: r.prerelease,
      body: "notes",
      assets: Object.entries(r.files).map(([name, b]) => ({
        name,
        size: r.listed?.[name] ?? b.length,
        browser_download_url: `https://github.com/${this.repo}/releases/download/${releaseTag(r.version)}/${name}`,
      })),
    };
  }

  private latestRelease(): FakeRelease | undefined {
    return this.latest !== null
      ? this.releases.find((r) => r.version === this.latest)
      : this.releases.find((r) => !r.draft && !r.prerelease);
  }

  /** An API answer with an ETag; a matching If-None-Match is a 304. */
  private api(body: string, init?: RequestInit): Response {
    const etag = `"${sha(new TextEncoder().encode(body)).slice(0, 16)}"`;
    if (new Headers(init?.headers).get("if-none-match") === etag) {
      this.notModified++;
      return new Response(null, { status: 304, headers: { etag } });
    }
    return new Response(body, {
      status: 200,
      headers: { etag, "content-type": "application/json" },
    });
  }

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    this.requests.push(input);
    if (this.down) throw new TypeError("fetch failed: connect ECONNREFUSED");
    const u = new URL(input);
    if (u.hostname === "api.github.com" && u.pathname === `/repos/${this.repo}/releases`) {
      if (this.apiStatus) return new Response("{}", { status: this.apiStatus });
      const perPage = Number(u.searchParams.get("per_page") ?? 30);
      return this.api(
        JSON.stringify(this.releases.slice(0, perPage).map((r) => this.json(r))),
        init,
      );
    }
    if (u.hostname === "api.github.com" && u.pathname === `/repos/${this.repo}/releases/latest`) {
      if (this.apiStatus) return new Response("{}", { status: this.apiStatus });
      const r = this.latestRelease();
      if (!r) return new Response('{"message":"Not Found"}', { status: 404 });
      return this.api(JSON.stringify(this.json(r)), init);
    }
    const dl = new RegExp(`^/${this.repo}/releases/download/([^/]+)/([^/]+)$`).exec(u.pathname);
    if (u.hostname === "github.com" && dl)
      return new Response(null, {
        status: 302,
        headers: { location: `${STORAGE}/${dl[1]}/${dl[2]}` },
      });
    if (input.startsWith(`${STORAGE}/`)) {
      const [tag, name] = input.slice(STORAGE.length + 1).split("/");
      const r = this.releases.find((x) => releaseTag(x.version) === tag);
      const b = r?.files[name!];
      if (!b) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(b), {
        status: 200,
        headers: { "content-length": String(b.length) },
      });
    }
    const other = this.elsewhere[input];
    if (other)
      return new Response(new Uint8Array(other), {
        status: 200,
        headers: { "content-length": String(other.length) },
      });
    return new Response("not found", { status: 404 });
  };
}
