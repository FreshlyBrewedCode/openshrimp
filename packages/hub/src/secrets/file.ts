import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DocumentStore, writeAtomic, type Sealer, type SecretDoc } from "./document.ts";
import { SecretError } from "./store.ts";

/**
 * The encrypted file (ADR 0013): `<config dir>/secrets.enc.json`, each value sealed with
 * AES-256-GCM (node:crypto) under a 256-bit key that lives **outside** the config dir.
 *
 * A sealed value is base64 of: a version byte (1), a random 96-bit nonce (new on every write),
 * the ciphertext and the 128-bit tag. The associated data binds the version and the secret's
 * name, so a value moved to another name (or another version) does not open. No passphrase, so
 * no KDF: the key is random bytes.
 *
 * Where the key comes from, first match wins:
 * 1. `OPENSHRIMP_SECRETS_KEY`: the key itself (base64 or hex of 32 bytes), e.g. a container's env.
 * 2. `OPENSHRIMP_SECRETS_KEY_FILE`: a file holding it (a mounted Docker secret, say); created
 *    (0600) on first use if it does not exist.
 * 3. `$CREDENTIALS_DIRECTORY/openshrimp-secrets.key`: a systemd credential (a service started
 *    with `LoadCredential=` or `LoadCredentialEncrypted=`), read only.
 * 4. The default: `<state dir>/secrets.key` (`~/.local/state/openshrimp`), created 0600 on the
 *    first `set`. It protects a copy of the config dir (a backup, a synced dotfolder), not
 *    someone who can read the whole home directory.
 * A key file inside the config dir is refused (never next to the data), and so is a key file
 * that others may read.
 */
export const FILE_DOC = "secrets.enc.json";
export const KEY_ENV = "OPENSHRIMP_SECRETS_KEY";
export const KEY_FILE_ENV = "OPENSHRIMP_SECRETS_KEY_FILE";
export const KEY_CREDENTIAL = "openshrimp-secrets.key";
export const DEFAULT_KEY_FILE = "secrets.key";

const VERSION = 1;
const NONCE = 12;
const TAG = 16;

export type KeyKind = "env" | "key file" | "systemd credential" | "state dir";

export interface KeySource {
  kind: KeyKind;
  /** The key file (not for `env`). */
  path?: string;
  /** For people: `OPENSHRIMP_SECRETS_KEY (the environment)`, `~/.local/state/openshrimp/secrets.key`. */
  where: string;
  /** May the hub create it when it is missing? */
  creatable: boolean;
}

/** `~/…` for a path in the home directory (shorter lines; the user's own machine). */
export const tilde = (p: string) => {
  const home = homedir();
  return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
};

const inside = (dir: string, p: string) => {
  const r = relative(resolve(dir), resolve(p));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** Where this hub's key is (nothing is read or created here). */
export function keySource(opts: {
  configDir: string;
  stateDir: string;
  env?: Record<string, string | undefined>;
}): KeySource {
  const env = opts.env ?? process.env;
  let src: KeySource;
  if (env[KEY_ENV]) src = { kind: "env", where: `${KEY_ENV} (the environment)`, creatable: false };
  else if (env[KEY_FILE_ENV]) {
    const path = resolve(env[KEY_FILE_ENV]!);
    src = { kind: "key file", path, where: `${tilde(path)} (${KEY_FILE_ENV})`, creatable: true };
  } else if (
    env.CREDENTIALS_DIRECTORY &&
    existsFile(join(env.CREDENTIALS_DIRECTORY, KEY_CREDENTIAL))
  )
    src = {
      kind: "systemd credential",
      path: join(env.CREDENTIALS_DIRECTORY, KEY_CREDENTIAL),
      where: `the systemd credential ${KEY_CREDENTIAL}`,
      creatable: false,
    };
  else {
    const path = join(opts.stateDir, DEFAULT_KEY_FILE);
    src = { kind: "state dir", path, where: tilde(path), creatable: true };
  }
  if (src.path && inside(opts.configDir, src.path))
    throw new SecretError(
      `the secrets key ${tilde(src.path)} is inside the config dir ${tilde(opts.configDir)}: keep it apart from the data it protects (another directory, ${KEY_ENV}, or a mounted file)`,
    );
  return src;
}

function existsFile(p: string) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 32 bytes from base64 (url or standard) or hex text, or 32 raw bytes. Never echoes the input. */
export function parseKey(raw: Uint8Array | string, where: string): Buffer {
  // 32 bytes can't be base64 (44) or hex (64) of a key: they are the key.
  if (typeof raw !== "string" && raw.length === 32) return Buffer.from(raw);
  const text = (typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")).trim();
  const key = /^[0-9a-fA-F]{64}$/.test(text)
    ? Buffer.from(text, "hex")
    : /^[A-Za-z0-9+/_-]{43}=?$/.test(text)
      ? Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64")
      : null;
  if (!key || key.length !== 32)
    throw new SecretError(
      `the secrets key in ${where} is not 32 bytes (base64 or hex): make one with: openssl rand -base64 32`,
    );
  return key;
}

/** A short id of a key (a hash, not the key): tells a wrong key from a damaged file. */
export const keyId = (key: Uint8Array) =>
  createHash("sha256").update("openshrimp secrets key id\0").update(key).digest("hex").slice(0, 16);

const aad = (name: string) => Buffer.from(`openshrimp secret\0${VERSION}\0${name}`);

export function sealValue(key: Uint8Array, name: string, value: string): string {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  c.setAAD(aad(name));
  const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), nonce, body, c.getAuthTag()]).toString("base64");
}

export function openValue(key: Uint8Array, name: string, sealed: string): string {
  const buf = Buffer.from(sealed, "base64");
  if (buf.length < 1 + NONCE + TAG)
    throw new SecretError(`the secret "${name}" is damaged (too short)`);
  if (buf[0] !== VERSION)
    throw new SecretError(`the secret "${name}" has an unknown format (version ${buf[0]})`);
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(1, 1 + NONCE), {
    authTagLength: TAG,
  });
  d.setAAD(aad(name));
  d.setAuthTag(buf.subarray(buf.length - TAG));
  try {
    return Buffer.concat([d.update(buf.subarray(1 + NONCE, buf.length - TAG)), d.final()]).toString(
      "utf8",
    );
  } catch {
    throw new SecretError(
      `the secret "${name}" does not decrypt: the file is damaged or it was written with another key`,
    );
  }
}

/** The key behind a `KeySource`: read, and created (only where allowed and only when asked). */
export class FileKey {
  private cached: Buffer | null = null;
  constructor(
    readonly source: KeySource,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  /** The key, or null when its file does not exist yet. */
  read(): Buffer | null {
    if (this.cached) return this.cached;
    const s = this.source;
    if (s.kind === "env") return (this.cached = parseKey(this.env[KEY_ENV]!, s.where));
    let st;
    try {
      st = statSync(s.path!);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new SecretError(`can't read the secrets key ${s.where}`);
    }
    if (s.kind !== "systemd credential" && (st.mode & 0o077) !== 0)
      throw new SecretError(
        `the secrets key ${s.where} may be read by others (mode ${(st.mode & 0o777).toString(8)}): chmod 600 it`,
      );
    return (this.cached = parseKey(readFileSync(s.path!), s.where));
  }

  /** Make a new key file (0600, in a 0700 dir). If another process made one first, that one wins. */
  create(): Buffer {
    const s = this.source;
    if (!s.creatable || !s.path) throw new SecretError(`the secrets key ${s.where} is missing`);
    mkdirSync(dirname(s.path), { recursive: true, mode: 0o700 });
    const tmp = `${s.path}.${process.pid}.new`;
    writeAtomic(tmp, `${randomBytes(32).toString("base64")}\n`);
    try {
      linkSync(tmp, s.path); // never replaces an existing key
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
    chmodSync(s.path, 0o600);
    const key = this.read();
    if (!key) throw new SecretError(`the secrets key ${s.where} could not be created`);
    return key;
  }
}

class FileSealer implements Sealer {
  constructor(private readonly key: FileKey) {}

  keyId() {
    const k = this.key.read();
    return k ? keyId(k) : null;
  }

  prepare(doc: SecretDoc | null) {
    if (this.key.read()) return;
    const held = Object.keys(doc?.secrets ?? {}).length;
    // Never a new key over secrets written with the old one.
    if (held > 0)
      throw new SecretError(
        `the secrets key ${this.key.source.where} is missing, and ${held} secret(s) were written with key id ${doc!.key}: restore that key, or remove ${FILE_DOC} and set them again`,
      );
    this.key.create();
  }

  async seal(name: string, value: string) {
    return sealValue(this.need(), name, value);
  }

  async open(name: string, sealed: string) {
    return openValue(this.need(), name, sealed);
  }

  private need(): Buffer {
    const k = this.key.read();
    if (!k)
      throw new SecretError(
        `the secrets key ${this.key.source.where} is missing: restore it, or remove ${FILE_DOC} and set the secrets again`,
      );
    return k;
  }
}

const PROTECTS: Record<KeyKind, string> = {
  "state dir":
    "protects a copy of the config dir (a backup, a synced folder), not someone who can read your whole home directory",
  "key file": "protects a copy of the config dir, as long as the key file is not copied with it",
  env: "protects a copy of the config dir; whoever can read the hub's environment has the key",
  "systemd credential":
    "protects a copy of the config dir; the key is handed over by systemd when the service starts",
};

export function encryptedFileStore(opts: {
  configDir: string;
  stateDir: string;
  env?: Record<string, string | undefined>;
}): DocumentStore & { key: FileKey } {
  const source = keySource(opts);
  const key = new FileKey(source, opts.env ?? process.env);
  const store = new DocumentStore(
    join(opts.configDir, FILE_DOC),
    {
      id: "file",
      key: source.kind,
      summary: `encrypted file, key ${source.kind === "env" || source.kind === "systemd credential" ? "from" : "in"} ${source.where}`,
      protects: PROTECTS[source.kind],
    },
    new FileSealer(key),
  );
  return Object.assign(store, { key });
}
