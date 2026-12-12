import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import { fromBase64url, toBase64url } from "@openshrimp/protocol";
import { fingerprint } from "./device-auth.ts";

/**
 * The hub's link key (ADR 0010, "The hub's long-term key"): an X25519 key pair, the hub's
 * credential in the Noise handshakes of protocol version 3. The hub id stays the hub's name; a
 * device pins both (the pairing task).
 *
 * - The private key lives in `hub-link.key` in the config dir: 32 bytes as unpadded base64url
 *   and a newline, mode 0600, written atomically, created at the first start. It is never
 *   logged; logs and `/link-key` show the public key's fingerprint.
 * - The public key is derived from it at start, not stored: `hub.json` (the hub id) stays as it
 *   is, so a hub of an earlier version reads this config dir unchanged (a rollback keeps working;
 *   the earlier hub ignores the new file).
 * - When the secret store (ADR 0013) exists, the private key moves there.
 */
export interface LinkKey {
  readonly private: Uint8Array;
  readonly public: Uint8Array;
  /** The public key's fingerprint, `a0b1-c2d3-e4f5`: what people compare. */
  readonly fingerprint: string;
}

export const LINK_KEY_FILE = "hub-link.key";

export function linkKeyFrom(privateKey: Uint8Array): LinkKey {
  const pub = linkSync().hubPublicKey(privateKey);
  return { private: privateKey, public: pub, fingerprint: fingerprint(pub) };
}

/** A new key in memory: the hub's default without a config dir (tests, embedding). */
export function memoryLinkKey(): LinkKey {
  return linkKeyFrom(linkSync().generateHubKey().slice(0, 32));
}

/** This hub's link key from `<dir>/hub-link.key`, created the first time. */
export function loadLinkKey(dir: string): LinkKey {
  const file = join(dir, LINK_KEY_FILE);
  if (existsSync(file)) {
    const key = fromBase64url(readFileSync(file, "utf8").trim(), 32);
    if (!key) throw new Error(`${file}: the hub's link key is not 32 bytes of base64url`);
    return linkKeyFrom(key);
  }
  const key = memoryLinkKey();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${toBase64url(key.private)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return key;
}
