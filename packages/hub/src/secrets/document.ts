import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { rememberSecret } from "./redact.ts";
import { checkName, checkValue, SecretError, type BackendInfo, type SecretStore } from "./store.ts";

/**
 * Seals one value under its name (the name is bound to it: a sealed value moved to another
 * name does not open) and opens it again. The backends differ only here.
 */
export interface Sealer {
  /** Written into the document; a document with another key id is refused before decrypting. */
  keyId(): string | null;
  /** Called under the document's lock before the first value is sealed (create a key, say). */
  prepare?(doc: SecretDoc | null): void;
  seal(name: string, value: string): Promise<string>;
  open(name: string, sealed: string): Promise<string>;
}

const Doc = z.object({
  version: z.literal(1),
  backend: z.string(),
  key: z.string().nullable(),
  /** name → sealed value (names are not secret: `secret list` shows them). */
  secrets: z.record(z.string(), z.string()),
});
export type SecretDoc = z.infer<typeof Doc>;

/** Read a document; null when there is none. A damaged one throws (never a value in the message). */
export function readDoc(file: string): SecretDoc | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SecretError(`can't read ${file}: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  try {
    return Doc.parse(JSON.parse(text));
  } catch {
    throw new SecretError(`${file} is damaged (not a secrets document); restore it from a backup`);
  }
}

/** How long a lock may be held before another process takes it over (a crashed writer). */
const STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Run `fn` holding `<file>.lock` (created exclusively; it holds the writer's pid). The hub and
 * the CLI may write at the same time: every write reads, changes and replaces the document
 * under this lock, so no update is lost. A lock whose process is gone, or older than 30 s, is
 * taken over.
 */
export async function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      const pid = Number(readFileSync(lock, "utf8"));
      const age = Date.now() - statSync(lock).mtimeMs;
      if ((pid > 0 && !alive(pid)) || age > STALE_MS) {
        unlinkSync(lock);
        continue;
      }
    } catch {
      continue; // released (or half written) between the checks: try again
    }
    if (Date.now() > deadline)
      throw new SecretError(`${lock} is held by another process; try again`);
    await Bun.sleep(5 + Math.random() * 20);
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * `withLock` for code that cannot wait asynchronously (`devices.json`, written by the CLI and,
 * since the phone pairs shrimps, by the hub): the same lock file, waiting by blocking for a few
 * milliseconds at a time.
 */
export function withLockSync<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      const pid = Number(readFileSync(lock, "utf8"));
      const age = Date.now() - statSync(lock).mtimeMs;
      if ((pid > 0 && !alive(pid)) || age > STALE_MS) {
        unlinkSync(lock);
        continue;
      }
    } catch {
      continue;
    }
    if (Date.now() > deadline) throw new Error(`${lock} is held by another process; try again`);
    Atomics.wait(nap, 0, 0, 5 + Math.random() * 20);
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Write `data` to `file` atomically (a temp file, fsync, rename), mode 0600. */
export function writeAtomic(file: string, data: string | Uint8Array) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, typeof data === "string" ? Buffer.from(data) : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/**
 * A store kept as one JSON document (mode 0600, written atomically under a lock): each value
 * sealed by the backend's `Sealer` under its own name. Both backends of this iteration use it;
 * they differ in the sealer and the file name.
 */
export class DocumentStore implements SecretStore {
  constructor(
    readonly file: string,
    readonly info: BackendInfo,
    private readonly sealer: Sealer,
  ) {}

  /** The names in the document, without opening any (for choosing and `secret status`). */
  names(): string[] {
    return Object.keys(readDoc(this.file)?.secrets ?? {}).sort();
  }

  private checkKey(doc: SecretDoc) {
    const id = this.sealer.keyId();
    if (doc.key !== null && id !== null && doc.key !== id)
      throw new SecretError(
        `${this.file} was written with another key (key id ${doc.key}; this key is ${id}): restore the key it was written with`,
      );
  }

  async get(name: string): Promise<string | null> {
    checkName(name);
    const doc = readDoc(this.file);
    const sealed = doc?.secrets[name];
    if (!doc || sealed === undefined) return null;
    this.checkKey(doc);
    const value = await this.sealer.open(name, sealed);
    rememberSecret(value);
    return value;
  }

  async set(name: string, value: string) {
    checkName(name);
    checkValue(name, value);
    rememberSecret(value);
    await withLock(this.file, async () => {
      const doc = readDoc(this.file);
      if (doc) this.checkKey(doc);
      this.sealer.prepare?.(doc);
      const sealed = await this.sealer.seal(name, value);
      this.write({
        version: 1,
        backend: this.info.id,
        key: this.sealer.keyId(),
        secrets: { ...doc?.secrets, [name]: sealed },
      });
    });
  }

  async list() {
    return this.names();
  }

  async remove(name: string) {
    checkName(name);
    return withLock(this.file, async () => {
      const doc = readDoc(this.file);
      if (!doc || !(name in doc.secrets)) return false;
      const { [name]: _gone, ...rest } = doc.secrets;
      // The last one gone: no document (so this backend no longer "holds the secrets").
      if (Object.keys(rest).length === 0) rmSync(this.file, { force: true });
      else this.write({ ...doc, secrets: rest });
      return true;
    });
  }

  private write(doc: SecretDoc) {
    writeAtomic(this.file, `${JSON.stringify(doc, null, 2)}\n`);
  }

  /** Whether the document exists and holds at least one secret. */
  holdsSecrets(): boolean {
    return existsSync(this.file) && this.names().length > 0;
  }
}
