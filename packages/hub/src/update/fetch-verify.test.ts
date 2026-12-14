import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_C6,
  hubTarballFile,
  RELEASE_INDEX_FILE,
  RELEASE_SIG_FILE,
  releaseFileUrl,
} from "@openshrimp/protocol";
import { fixtureKey, makeRelease } from "./fake-github.ts";
import { DownloadError, downloadVerified, fetchCapped, type FetchPolicy } from "./fetch-verify.ts";
import {
  assertVerifiedAsset,
  firmwareAsset,
  hubAsset,
  isVerifiedIndex,
  runtimeAsset,
  verifyIndex,
  type VerifiedAsset,
  type VerifiedIndex,
} from "./verified.ts";

// The download helper the update check, the install and staging firmware share: https to the
// release hosts only, redirects checked, a size cap while streaming, the SHA-256 before the file
// is kept. A fake `fetch` answers; no network.

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-fetch-"));
  dirs.push(d);
  return d;
};

const FILE = new TextEncoder().encode("the hub's tarball, every byte of it");
const URL0 = "https://github.com/o/r/releases/download/v1/file.tar.gz";
const STORE = "https://objects.githubusercontent.com/x/file.tar.gz";

/** A fake server: a map of URL → answer. */
function server(routes: Record<string, () => Response>) {
  const asked: string[] = [];
  const policy: FetchPolicy = {
    fetch: async (u: string) => {
      asked.push(u);
      const r = routes[u];
      return r ? r() : new Response("no", { status: 404 });
    },
  };
  return { asked, policy };
}
const redirect = (to: string) => () =>
  new Response(null, { status: 302, headers: { location: to } });
const body =
  (b: Uint8Array, length = b.length) =>
  () =>
    new Response(new Uint8Array(b), { headers: { "content-length": String(length) } });
/** A body with no length: the cap holds while it streams. */
const stream = (b: Uint8Array) => () => new Response(new Blob([new Uint8Array(b)]).stream());

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DownloadError);
    return (e as Error).message;
  }
  throw new Error("not refused");
}

describe("where a download may go", () => {
  test("https to a release host, through GitHub's redirect", async () => {
    const s = server({ [URL0]: redirect(STORE), [STORE]: body(FILE) });
    expect(await fetchCapped(URL0, 1000, "the file", s.policy)).toEqual(FILE);
    expect(s.asked).toEqual([URL0, STORE]);
  });

  test("plain http, another host, a redirect elsewhere, too many redirects: refused", async () => {
    const s = server({
      [URL0]: redirect("https://evil.example/file"),
      "https://github.com/a": redirect("https://github.com/b"),
      "https://github.com/b": redirect("https://github.com/a"),
    });
    expect(await refused(fetchCapped("http://github.com/x", 10, "f", s.policy))).toBe(
      "http://github.com is not https: refused",
    );
    expect(await refused(fetchCapped("https://example.com/x", 10, "f", s.policy))).toBe(
      "example.com is not a host releases come from: refused",
    );
    expect(await refused(fetchCapped(URL0, 10, "f", s.policy))).toBe(
      "evil.example is not a host releases come from: refused",
    );
    expect(await refused(fetchCapped("https://github.com/a", 10, "f", s.policy))).toBe(
      "more than 5 redirects: refused",
    );
    expect(await refused(fetchCapped("https://github.com:8443/x", 10, "f", s.policy))).toContain(
      "not a host releases come from",
    );
  });

  test("loopback http only when a development source asks for it", async () => {
    const s = server({ "http://127.0.0.1:7975/release.json": body(FILE) });
    const dev = { ...s.policy, hosts: ["127.0.0.1"], loopbackHttp: true };
    expect(await fetchCapped("http://127.0.0.1:7975/release.json", 1000, "f", dev)).toEqual(FILE);
    expect(await refused(fetchCapped("http://192.0.2.1/release.json", 1000, "f", dev))).toContain(
      "not https",
    );
  });

  test("no answer: unreachable, in one line", async () => {
    const e = await fetchCapped(URL0, 10, "f", {
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    }).then(
      () => null,
      (x: DownloadError) => x,
    );
    expect([e?.kind, e?.message]).toEqual([
      "unreachable",
      "github.com did not answer (fetch failed)",
    ]);
  });
});

describe("the size cap", () => {
  test("a length above the cap is refused before reading; a stream past it is cut", async () => {
    const s = server({ [URL0]: body(FILE), [STORE]: stream(FILE) });
    expect(await refused(fetchCapped(URL0, 10, "the index", s.policy))).toBe(
      `the index is ${FILE.length} bytes, more than the 10 it may have: not downloaded`,
    );
    expect(await refused(fetchCapped(STORE, 10, "the index", s.policy))).toBe(
      "the index is more than 10 bytes: cut off",
    );
  });
});

describe("downloadVerified: only what a verified index names", () => {
  const key = fixtureKey();
  const files = makeRelease({ version: "0.4.0", order: 4, key });
  const TARBALL = files[hubTarballFile("0.4.0")]!;
  const KEYS = [
    {
      public: key.public,
      channels: ["stable" as const, "prerelease" as const],
    },
  ];
  const verified = async () => {
    const v = await verifyIndex(files[RELEASE_INDEX_FILE]!, files[RELEASE_SIG_FILE]!, KEYS);
    if (!v.ok) throw new Error(v.message);
    return v.index;
  };
  const URL1 = releaseFileUrl("v0.4.0", hubTarballFile("0.4.0"));
  const STORE1 = "https://objects.githubusercontent.com/x/tarball";
  const to = () => join(temp(), "hub.tar.gz");

  test("the right bytes are kept", async () => {
    const s = server({ [URL1]: redirect(STORE1), [STORE1]: stream(TARBALL) });
    const a = hubAsset(await verified());
    expect([a.url, a.size, a.what]).toEqual([URL1, TARBALL.length, "the hub's tarball"]);
    const file = to();
    expect(await downloadVerified(a, file, s.policy)).toEqual({
      file,
      size: TARBALL.length,
      sha256: a.sha256,
    });
    expect(new Uint8Array(readFileSync(file))).toEqual(new Uint8Array(TARBALL));
    expect(readdirSync(join(file, ".."))).toEqual(["hub.tar.gz"]);
  });

  test("a wrong byte, a longer file, a shorter one, a wrong length: thrown away, nothing left", async () => {
    const wrong = new Uint8Array(TARBALL);
    wrong[3] = wrong[3]! ^ 1;
    const longer = new Uint8Array([...TARBALL, 0]);
    const n = TARBALL.length;
    const cases: [() => Response, string][] = [
      [stream(wrong), "the hub's tarball does not match the release's SHA-256: thrown away"],
      [
        stream(longer),
        `the hub's tarball is longer than the ${n} bytes the release says: thrown away`,
      ],
      [
        stream(TARBALL.subarray(1)),
        `the hub's tarball ended at ${n - 1} of ${n} bytes: thrown away`,
      ],
      [
        body(longer),
        `the hub's tarball is ${n + 1} bytes, not the ${n} the release says: not downloaded`,
      ],
    ];
    const a = hubAsset(await verified());
    for (const [answer, words] of cases) {
      const file = to();
      expect(await refused(downloadVerified(a, file, server({ [URL1]: answer }).policy))).toBe(
        words,
      );
      expect(readdirSync(join(file, ".."))).toEqual([]);
    }
  });

  test("sizes and hashes from anywhere but a verified index are refused before any request", async () => {
    const s = server({ [URL1]: stream(TARBALL) });
    const index = await verified();
    const real = hubAsset(index);
    const byHand = { ...real, sha256: "0".repeat(64) } as VerifiedAsset;
    const unverified = JSON.parse(
      new TextDecoder().decode(files[RELEASE_INDEX_FILE]!),
    ) as VerifiedIndex;
    for (const attempt of [
      () => downloadVerified(byHand, to(), s.policy),
      () => downloadVerified({ ...real } as VerifiedAsset, to(), s.policy),
      async () => downloadVerified(hubAsset(unverified), to(), s.policy),
    ])
      expect(
        await attempt().then(
          () => "downloaded",
          (e: Error) => e.constructor.name,
        ),
      ).toBe("TypeError");
    // What was verified cannot be changed afterwards.
    expect(() => {
      (index.hub as { sha256: string }).sha256 = "0".repeat(64);
    }).toThrow();
    expect(() => {
      (real as { size: number }).size = 1;
    }).toThrow();
    expect(s.asked).toEqual([]);
    expect(firmwareAsset(index, BOARD_C6)?.what).toBe(`the image for ${BOARD_C6}`);
    expect(runtimeAsset(index, "linux-x64")?.url).toContain("oven-sh/bun");
    expect(runtimeAsset(index, "plan9-mips")).toBeNull();
  });

  test("an index never passes for an asset, nor an asset for an index", async () => {
    const s = server({ [URL1]: stream(TARBALL) });
    const index = await verified();
    const real = hubAsset(index);
    expect(isVerifiedIndex(index)).toBe(true);
    expect(isVerifiedIndex(real)).toBe(false);
    expect(() => assertVerifiedAsset(real)).not.toThrow();
    expect(() => assertVerifiedAsset(index)).toThrow(TypeError);
    expect(() => hubAsset(real as unknown as VerifiedIndex)).toThrow(TypeError);
    expect(() => runtimeAsset(real as unknown as VerifiedIndex, "linux-x64")).toThrow(TypeError);
    const asAsset = index as unknown as VerifiedAsset;
    expect(
      await downloadVerified(asAsset, to(), s.policy).then(
        () => "downloaded",
        (e: Error) => e.constructor.name,
      ),
    ).toBe("TypeError");
    expect(s.asked).toEqual([]);
  });
});

describe("a body that stops coming", () => {
  test("the time-out covers the body: given up in its own sentence", async () => {
    const policy: FetchPolicy = {
      timeoutMs: 50,
      fetch: async (_u, init) => {
        // Headers at once, then a body that never ends: only the time-out stops it.
        const signal = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([1, 2, 3]));
            signal?.addEventListener("abort", () => c.error(signal.reason));
          },
        });
        return new Response(body, { status: 200 });
      },
    };
    const e = await fetchCapped(URL0, 1000, "the index", policy).then(
      () => null,
      (x: DownloadError) => x,
    );
    expect([e?.kind, e?.message]).toEqual([
      "unreachable",
      "the index stopped coming: the download took longer than it may and was given up",
    ]);
  });
});
