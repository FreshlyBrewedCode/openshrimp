import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { RELEASE_DOWNLOAD_HOSTS } from "@openshrimp/protocol";

/**
 * Fetching a release's files (epic #227): the one place the hub downloads from the internet, for
 * the update check (the small index and its signature) and, later, installing (the hub's tarball,
 * Bun) and staging firmware. Everything here holds for every download:
 *
 * - **https only**, to the hosts the policy names (a release's: github.com and the storage it
 *   redirects to, `RELEASE_DOWNLOAD_HOSTS`). Redirects are followed by hand, at most
 *   `MAX_REDIRECTS`, each one checked the same way; a redirect elsewhere is refused.
 * - **A size cap enforced while streaming:** a `Content-Length` above the cap is refused before a
 *   byte is read, and the stream is cut the moment it passes the cap (a server may lie about the
 *   length, or send none).
 * - **`downloadVerified`** knows the exact size and SHA-256 beforehand (from a verified index)
 *   and writes to `<file>.part`, renamed into place only when both match; a wrong byte throws the
 *   file away.
 * - **Nothing personal is sent:** the `User-Agent` names the project and the hub's version, no
 *   account, no cookie.
 *
 * Errors are `DownloadError`s with a sentence for people.
 */

export const MAX_REDIRECTS = 5;
/** How long one request may take before it is given up (the small files; a big download sets its own). */
export const FETCH_TIMEOUT_MS = 30_000;

export class DownloadError extends Error {
  constructor(
    message: string,
    /** `unreachable`: no answer (the network, DNS, a time-out); `refused`: an answer we refuse. */
    readonly kind: "unreachable" | "refused" | "status",
    /** The HTTP status, when the server answered with one we do not take. */
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface FetchPolicy {
  /** The fetch to use (tests: a fake; default: the global one). */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** The hosts a request may go to, the first one and every redirect. */
  hosts?: readonly string[];
  /** Headers for every request (the `User-Agent`). */
  headers?: Record<string, string>;
  timeoutMs?: number;
  /**
   * Development only (`update check --dev --from http://127.0.0.1:…`): plain http to a loopback
   * address, any port. Never set by the hub.
   */
  loopbackHttp?: boolean;
}

/** The `User-Agent` of the hub's requests: the project and its version, nothing else. */
export const userAgent = (version: string) => `openshrimp-hub/${version}`;

const isLoopback = (host: string) =>
  host === "127.0.0.1" || host === "localhost" || host === "[::1]";

function checkUrl(raw: string, policy: FetchPolicy): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new DownloadError(`"${raw.slice(0, 200)}" is not an address`, "refused");
  }
  if (policy.loopbackHttp && u.protocol === "http:" && isLoopback(u.hostname)) return u;
  if (u.protocol !== "https:")
    throw new DownloadError(`${u.protocol}//${u.host} is not https: refused`, "refused");
  const hosts = policy.hosts ?? RELEASE_DOWNLOAD_HOSTS;
  if (!hosts.includes(u.hostname) || (u.port !== "" && u.port !== "443"))
    throw new DownloadError(`${u.host} is not a host releases come from: refused`, "refused");
  if (u.username || u.password)
    throw new DownloadError("an address with a user name or password: refused", "refused");
  return u;
}

/** GET `url`, following redirects by hand under the policy; the final response (2xx or not). */
export async function fetchFollowing(
  url: string,
  policy: FetchPolicy,
  extra: Record<string, string> = {},
): Promise<{ res: Response; url: string }> {
  const f = policy.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  let at = checkUrl(url, policy);
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await f(at.href, {
        method: "GET",
        redirect: "manual",
        headers: { ...policy.headers, ...extra },
        signal: AbortSignal.timeout(policy.timeoutMs ?? FETCH_TIMEOUT_MS),
      });
    } catch (e) {
      const why = (e as Error).name === "TimeoutError" ? "no answer in time" : (e as Error).message;
      throw new DownloadError(`${at.host} did not answer (${why})`, "unreachable");
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      void res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) throw new DownloadError(`${at.host} redirected nowhere`, "refused");
      if (hop >= MAX_REDIRECTS)
        throw new DownloadError(`more than ${MAX_REDIRECTS} redirects: refused`, "refused");
      at = checkUrl(new URL(location, at).href, policy);
      // Headers of the first request (a conditional one's) do not travel to another host.
      extra = {};
      continue;
    }
    return { res, url: at.href };
  }
}

/** Reads a body, refusing it past `max` bytes (by its length up front, then while it streams). */
export async function readCapped(res: Response, max: number, what: string): Promise<Uint8Array> {
  const length = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length > max) {
    void res.body?.cancel();
    throw new DownloadError(
      `${what} is ${length} bytes, more than the ${max} it may have: not downloaded`,
      "refused",
    );
  }
  const chunks: Uint8Array[] = [];
  let got = 0;
  for await (const chunk of streamOf(res)) {
    got += chunk.length;
    if (got > max) throw new DownloadError(`${what} is more than ${max} bytes: cut off`, "refused");
    chunks.push(chunk);
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function* streamOf(res: Response): AsyncGenerator<Uint8Array> {
  if (!res.body) return;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** A small file (an index, a signature), at most `max` bytes. */
export async function fetchCapped(
  url: string,
  max: number,
  what: string,
  policy: FetchPolicy,
): Promise<Uint8Array> {
  const { res, url: final } = await fetchFollowing(url, policy);
  if (res.status !== 200) {
    void res.body?.cancel();
    throw new DownloadError(
      `${what}: ${new URL(final).host} answered ${res.status}`,
      "status",
      res.status,
    );
  }
  return readCapped(res, max, what);
}

export interface VerifiedFile {
  url: string;
  /** The exact size and SHA-256 (lowercase hex) the file must have: from a verified index. */
  size: number;
  sha256: string;
  /** The largest the file may be at all (the index's cap for its kind). */
  max: number;
  /** Where it goes; written as `<to>.part` and renamed only when it matches. */
  to: string;
  /** What it is, for the messages ("the hub's tarball"). */
  what: string;
}

/**
 * Download a file whose size and SHA-256 are known: streamed to `<to>.part`, hashed as it comes,
 * cut off past its size, renamed into place only when the size and the hash match. On any
 * failure nothing is left behind. For the install (task J) and staging firmware (task K).
 */
export async function downloadVerified(
  f: VerifiedFile,
  policy: FetchPolicy,
): Promise<{ file: string; size: number; sha256: string }> {
  if (!Number.isInteger(f.size) || f.size < 0 || f.size > f.max)
    throw new DownloadError(
      `${f.what} is said to be ${f.size} bytes, more than the ${f.max} it may have: not downloaded`,
      "refused",
    );
  if (!/^[0-9a-f]{64}$/.test(f.sha256))
    throw new DownloadError(`${f.what}: not a SHA-256 to check against`, "refused");
  const { res, url: final } = await fetchFollowing(f.url, policy);
  if (res.status !== 200) {
    void res.body?.cancel();
    throw new DownloadError(
      `${f.what}: ${new URL(final).host} answered ${res.status}`,
      "status",
      res.status,
    );
  }
  const length = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length !== f.size) {
    void res.body?.cancel();
    throw new DownloadError(
      `${f.what} is ${length} bytes, not the ${f.size} the release says: not downloaded`,
      "refused",
    );
  }
  const part = `${f.to}.${randomBytes(4).toString("hex")}.part`;
  const fd = openSync(part, "wx", 0o600);
  const hash = createHash("sha256");
  let got = 0;
  let ok = false;
  try {
    for await (const chunk of streamOf(res)) {
      got += chunk.length;
      if (got > f.size)
        throw new DownloadError(
          `${f.what} is longer than the ${f.size} bytes the release says: thrown away`,
          "refused",
        );
      hash.update(chunk);
      writeSync(fd, chunk);
    }
    if (got !== f.size)
      throw new DownloadError(
        `${f.what} ended at ${got} of ${f.size} bytes: thrown away`,
        "unreachable",
      );
    const sha256 = hash.digest("hex");
    if (sha256 !== f.sha256)
      throw new DownloadError(
        `${f.what} does not match the release's SHA-256: thrown away`,
        "refused",
      );
    fsyncSync(fd);
    ok = true;
    return { file: f.to, size: got, sha256 };
  } finally {
    closeSync(fd);
    if (ok) renameSync(part, f.to);
    else rmSync(part, { force: true });
  }
}
