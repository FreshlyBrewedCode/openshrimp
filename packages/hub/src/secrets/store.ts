/**
 * The secret store (ADR 0013): one interface for every credential the hub must *use* (an MCP
 * server's API key or OAuth token, a provider key for a brain). Nothing else in the hub writes
 * one to disk. Bearer tokens stay hashed in `tokens.json` and device keys public in
 * `devices.json`: those are not secrets the hub uses, so they are not here.
 *
 * Names are namespaced paths: `mcp/<server>/<what>`, `provider/<role>/<what>`. Values are text
 * (UTF-8). A value never appears in a log line, an error message, an argument of a process or a
 * result: errors name the secret, never its value, and every value read or written is handed to
 * the redaction (redact.ts) that the hub log and the brain log run through.
 */

export type BackendId = "systemd-creds" | "file" | "memory";

/** Which backend keeps the secrets and where its key is: for the start line, `/health`, `secret status`. */
export interface BackendInfo {
  id: BackendId;
  /** Where the key is, in one word or two: `host` (systemd-creds), `env`, `key file`, `state dir`, `systemd credential`, `memory`. */
  key: string;
  /** For people, short: `systemd-creds, host key`, `encrypted file, key in ~/.local/state/openshrimp/secrets.key`. */
  summary: string;
  /** What it protects against and what not, in one sentence. */
  protects: string;
}

export interface SecretStore {
  readonly info: BackendInfo;
  /** The value, or null when there is no secret of this name. */
  get(name: string): Promise<string | null>;
  /** Store (or replace) a secret. */
  set(name: string, value: string): Promise<void>;
  /** The names, sorted; never the values. */
  list(): Promise<string[]>;
  /** Remove it; false when there was none. */
  remove(name: string): Promise<boolean>;
}

/** An error about a secret. Its message names secrets and files, never a value or a key. */
export class SecretError extends Error {
  override name = "SecretError";
}

/** A value is at most this long (an OAuth token set is a few KB). */
export const MAX_VALUE_BYTES = 64 * 1024;

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `mcp/gmail/token`: segments of letters, digits, `.`, `_`, `-` (not starting with a dot), at most 128 characters. */
export function checkName(name: string): string {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > 128 ||
    !name.split("/").every((s) => SEGMENT.test(s))
  )
    throw new SecretError(
      `not a secret name: ${JSON.stringify(String(name).slice(0, 140))} (segments of letters, digits, ".", "_", "-" joined by "/", e.g. mcp/gmail/token; at most 128 characters)`,
    );
  return name;
}

export function checkValue(name: string, value: string) {
  if (typeof value !== "string" || value.length === 0)
    throw new SecretError(`the secret "${name}" is empty`);
  if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES)
    throw new SecretError(`the secret "${name}" is longer than ${MAX_VALUE_BYTES / 1024} KB`);
}
