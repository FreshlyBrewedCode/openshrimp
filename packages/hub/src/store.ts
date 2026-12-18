import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Log } from "./hub.ts";

/**
 * Named JSON documents in one directory, the hub's persistence (ADR 0007): `<dir>/<name>.json`.
 *
 * - **Atomic writes:** a write goes to a temp file next to the document, is flushed to disk and
 *   renamed over it, so a crash leaves the old document or the new one, never half of one.
 *   Temp files a crash left behind are removed when the store opens.
 * - **A size cap** per document (the serialized JSON, in bytes): `set` refuses a larger one with
 *   a `TooLargeError` and leaves the stored document as it was.
 * - **Corrupt documents** (not JSON) are reported through `log`, renamed to
 *   `<name>.json.corrupt-<time>` (kept for a human to look at) and read as missing: the hub
 *   carries on. A consumer that finds a document readable but wrong (its schema) calls `setAside`.
 * - Directories are created on the first write (mode 0700), never on open, so a hub that stores
 *   nothing leaves nothing behind.
 *
 * Synchronous on purpose: documents are small, writes are rare, and a sync write cannot
 * interleave with another one for the same document.
 */

/** A document name: a letter or digit, then letters, digits, `.`, `_`, `-` (≤ 64). */
export const DOC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `set` refused a document over the store's cap. */
export class TooLargeError extends Error {
  constructor(
    readonly doc: string,
    readonly bytes: number,
    readonly max: number,
  ) {
    super(`"${doc}" is ${bytes} bytes, more than the ${max} allowed`);
    this.name = "TooLargeError";
  }
}

export interface DocStoreOptions {
  /** The cap per document, in bytes of serialized JSON. */
  maxBytes: number;
  log?: Log;
}

export class DocStore {
  readonly maxBytes: number;
  private readonly log: Log;

  constructor(
    readonly dir: string,
    opts: DocStoreOptions,
  ) {
    this.maxBytes = opts.maxBytes;
    this.log = opts.log ?? (() => {});
    if (existsSync(dir))
      for (const f of readdirSync(dir))
        if (/\.json\.[0-9a-f]{8}\.tmp$/.test(f)) rmSync(join(dir, f), { force: true });
  }

  file(name: string): string {
    if (!DOC_NAME.test(name)) throw new Error(`not a document name: "${name}"`);
    return join(this.dir, `${name}.json`);
  }

  has(name: string): boolean {
    return existsSync(this.file(name));
  }

  /** The document, or undefined when it is missing or was corrupt (then it is set aside). */
  get(name: string): unknown {
    const file = this.file(name);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch {
      this.setAside(name, "not valid JSON");
      return undefined;
    }
  }

  /** Store the document (atomically). Throws `TooLargeError` over the cap; nothing changes then. */
  set(name: string, value: unknown): void {
    const file = this.file(name);
    const text = JSON.stringify(value, null, 2) + "\n";
    const bytes = Buffer.byteLength(text);
    if (bytes > this.maxBytes) throw new TooLargeError(name, bytes, this.maxBytes);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    syncDir(this.dir);
  }

  delete(name: string): boolean {
    const file = this.file(name);
    if (!existsSync(file)) return false;
    rmSync(file);
    return true;
  }

  /** The names of the stored documents, sorted. Only files count (a directory is not one). */
  names(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((f) => (f.isFile() || f.isSymbolicLink()) && f.name.endsWith(".json"))
      .map((f) => f.name.slice(0, -".json".length))
      .filter((n) => DOC_NAME.test(n))
      .sort();
  }

  /** Move a bad document out of the way (kept as `<name>.json.corrupt-<time>`) and report it. */
  setAside(name: string, why: string): void {
    const file = this.file(name);
    if (!existsSync(file)) return;
    const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(file, aside);
    this.log(`store: ${file} ${why}; set aside as ${aside}`);
  }
}

/** Make a rename durable (POSIX: the directory entry). Best effort where it is not supported. */
export function syncDir(dir: string) {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // Not every platform can fsync a directory; the rename is still atomic.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Versioned documents, for app manifests: `<dir>/<name>/<version>.json`. Each `save` is a new
 * version (1, 2, …; numbers are never reused while a version is kept), and only the newest
 * `keep` are kept. `latest` returns the newest readable one: a corrupt newest version is set
 * aside and the one before it is used, so a bad write costs one version, not the app.
 */
export class VersionedStore {
  readonly keep: number;
  private readonly maxBytes: number;
  private readonly log?: Log;

  constructor(
    readonly dir: string,
    opts: DocStoreOptions & { keep?: number },
  ) {
    this.keep = Math.max(1, opts.keep ?? 10);
    this.maxBytes = opts.maxBytes;
    this.log = opts.log;
  }

  private docs(name: string): DocStore {
    if (!DOC_NAME.test(name)) throw new Error(`not a document name: "${name}"`);
    return new DocStore(join(this.dir, name), { maxBytes: this.maxBytes, log: this.log });
  }

  /** The kept versions of `name`, oldest first. */
  versions(name: string): number[] {
    return this.docs(name)
      .names()
      .filter((n) => /^[1-9][0-9]*$/.test(n))
      .map(Number)
      .sort((a, b) => a - b);
  }

  /** Store a new version; returns its number. Older versions beyond `keep` are dropped. */
  save(name: string, value: unknown): number {
    const docs = this.docs(name);
    const all = this.versions(name);
    const version = (all.at(-1) ?? 0) + 1;
    docs.set(String(version), value);
    for (const v of [...all, version].slice(0, -this.keep)) docs.delete(String(v));
    return version;
  }

  get(name: string, version: number): unknown {
    return this.docs(name).get(String(version));
  }

  /** The newest readable version, or undefined. */
  latest(name: string): { version: number; value: unknown } | undefined {
    const docs = this.docs(name);
    for (const version of this.versions(name).reverse()) {
      const value = docs.get(String(version));
      if (value !== undefined) return { version, value };
    }
    return undefined;
  }

  /** Every name with at least one kept version, sorted. */
  names(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && DOC_NAME.test(e.name) && this.versions(e.name).length > 0)
      .map((e) => e.name)
      .sort();
  }

  /** Remove every version of `name`. */
  remove(name: string): boolean {
    const dir = this.docs(name).dir;
    if (!existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  }
}
