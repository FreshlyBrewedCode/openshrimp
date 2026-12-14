import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError, downloadVerified, fetchCapped, type FetchPolicy } from "./fetch-verify.ts";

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
const SHA = createHash("sha256").update(FILE).digest("hex");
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

describe("downloadVerified", () => {
  const file = (o: Partial<Parameters<typeof downloadVerified>[0]> = {}) => {
    const d = temp();
    return {
      url: URL0,
      size: FILE.length,
      sha256: SHA,
      max: 1000,
      to: join(d, "file.tar.gz"),
      what: "the hub's tarball",
      ...o,
    };
  };

  test("the right bytes are kept", async () => {
    const s = server({ [URL0]: redirect(STORE), [STORE]: stream(FILE) });
    const f = file();
    expect(await downloadVerified(f, s.policy)).toEqual({
      file: f.to,
      size: FILE.length,
      sha256: SHA,
    });
    expect(new Uint8Array(readFileSync(f.to))).toEqual(FILE);
    expect(readdirSync(join(f.to, ".."))).toEqual(["file.tar.gz"]);
  });

  test("a wrong byte, a longer file, a shorter one, a wrong length: thrown away, nothing left", async () => {
    const wrong = new Uint8Array(FILE);
    wrong[3] = wrong[3]! ^ 1;
    const longer = new Uint8Array([...FILE, 0]);
    const cases: [() => Response, string][] = [
      [stream(wrong), "the hub's tarball does not match the release's SHA-256: thrown away"],
      [
        stream(longer),
        `the hub's tarball is longer than the ${FILE.length} bytes the release says: thrown away`,
      ],
      [
        stream(FILE.subarray(1)),
        `the hub's tarball ended at ${FILE.length - 1} of ${FILE.length} bytes: thrown away`,
      ],
      [
        body(longer),
        `the hub's tarball is ${FILE.length + 1} bytes, not the ${FILE.length} the release says: not downloaded`,
      ],
    ];
    for (const [answer, words] of cases) {
      const f = file();
      expect(await refused(downloadVerified(f, server({ [URL0]: answer }).policy))).toBe(words);
      expect(existsSync(f.to)).toBe(false);
      expect(readdirSync(join(f.to, ".."))).toEqual([]);
    }
  });

  test("a size above the kind's cap is refused before any request", async () => {
    const s = server({ [URL0]: body(FILE) });
    expect(await refused(downloadVerified(file({ size: 2000 }), s.policy))).toContain(
      "more than the 1000 it may have",
    );
    expect(s.asked).toEqual([]);
  });
});
