import type { DocumentStore } from "./document.ts";
import { encryptedFileStore } from "./file.ts";
import { probeSystemdCreds, systemdCredsStore, type CredsProbe } from "./systemd-creds.ts";
import { SecretError, type SecretStore } from "./store.ts";

export { MemorySecretStore } from "./memory.ts";
export { redactSecrets, rememberSecret } from "./redact.ts";
export { SecretError, type BackendInfo, type SecretStore } from "./store.ts";

/**
 * Choosing the backend (ADR 0013). In order:
 * 1. **A setting** (`--secrets <backend>`, env `OPENSHRIMP_SECRETS`): that one, or an error
 *    when it is not usable here.
 * 2. **The one that holds the secrets:** when exactly one backend's document holds secrets,
 *    that one, so the hub and the CLI (whose environments differ) agree without a setting, and
 *    a stronger backend becoming available later moves nothing by surprise (that is
 *    `openshrimp secret migrate`).
 * 3. **The strongest available:** `systemd-creds` (user scope, host key) where it works, else
 *    the encrypted file.
 */
export const BACKENDS = ["systemd-creds", "file"] as const;
export type Backend = (typeof BACKENDS)[number];
export const SECRETS_ENV = "OPENSHRIMP_SECRETS";

export interface OpenOptions {
  configDir: string;
  stateDir: string;
  env?: Record<string, string | undefined>;
  /** `--secrets`; else `OPENSHRIMP_SECRETS`. */
  force?: string;
  /** Tests: instead of running systemd-creds. */
  probe?: () => Promise<CredsProbe>;
}

export interface Opened {
  store: SecretStore & { file: string; holdsSecrets(): boolean };
  /** Why this one: `set by OPENSHRIMP_SECRETS`, `it holds the secrets`, `the strongest here`. */
  why: string;
  systemdCreds: CredsProbe;
  /** Both backends hold secrets (a migration cut short), and the like. */
  warnings: string[];
}

export function parseBackend(raw: string, from: string): Backend {
  const v = raw.trim();
  if ((BACKENDS as readonly string[]).includes(v)) return v as Backend;
  throw new SecretError(`${from}: "${v}" is not ${BACKENDS.join(" or ")}`);
}

/** One backend, as asked (for `secret migrate`); an error when it is not usable here. */
export function openBackend(
  id: Backend,
  opts: OpenOptions,
  creds: CredsProbe,
): DocumentStore & { holdsSecrets(): boolean } {
  if (id === "file") return encryptedFileStore(opts);
  if (!creds.ok || !creds.bin)
    throw new SecretError(`systemd-creds is not usable here: ${creds.why ?? "unknown"}`);
  return systemdCredsStore({
    configDir: opts.configDir,
    bin: creds.bin,
    ...(creds.run ? { run: creds.run } : {}),
  });
}

export async function openSecretStore(opts: OpenOptions): Promise<Opened> {
  const env = opts.env ?? process.env;
  const o = { ...opts, env };
  const creds = await (opts.probe ?? probeSystemdCreds)();
  const forced =
    opts.force !== undefined
      ? parseBackend(opts.force, "--secrets")
      : env[SECRETS_ENV]
        ? parseBackend(env[SECRETS_ENV]!, SECRETS_ENV)
        : null;
  if (forced)
    return {
      store: openBackend(forced, o, creds),
      why: opts.force !== undefined ? "set by --secrets" : `set by ${SECRETS_ENV}`,
      systemdCreds: creds,
      warnings: [],
    };

  // Which documents hold secrets (names only: nothing is decrypted, no key is needed).
  const file = encryptedFileStore(o);
  const credsDoc = creds.ok
    ? openBackend("systemd-creds", o, creds)
    : systemdCredsStore({ configDir: opts.configDir, bin: "systemd-creds" });
  const holding = [credsDoc, file].filter((s) => s.holdsSecrets());
  const warnings: string[] = [];
  if (holding.length === 2)
    warnings.push(
      "both systemd-creds and the encrypted file hold secrets (a migration cut short?): run openshrimp secret migrate again",
    );
  const held = holding.find((s) => s !== credsDoc || creds.ok);
  if (held) return { store: held, why: "it holds the secrets", systemdCreds: creds, warnings };
  if (holding.length > 0)
    throw new SecretError(
      `the secrets are in systemd-creds (${credsDoc.file}), which is not usable here: ${creds.why}`,
    );
  return creds.ok
    ? { store: credsDoc, why: "the strongest here", systemdCreds: creds, warnings }
    : {
        store: file,
        why: `the strongest here (systemd-creds: ${creds.why})`,
        systemdCreds: creds,
        warnings,
      };
}

/** The hub's one line: `systemd-creds, host key (…)`. */
export const secretsLine = (s: SecretStore) => `${s.info.summary} (${s.info.protects})`;
