import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

/**
 * The launcher starts the hub in its release's folder (docs/agents/releases.md, "The launcher"),
 * and says in `OPENSHRIMP_CALLER_DIR` where it was started itself. What the owner typed is meant
 * from there: `launcher update verify-dir ./dist`, `--config-dir ./x`, a relative
 * `OPENSHRIMP_DATA_DIR`. This is the one place that reads them so, before anything else of the CLI
 * runs (so nothing is ever made inside a release folder):
 *
 * - the dirs and files the environment names (`OPENSHRIMP_CONFIG_DIR`, `_DATA_DIR`, `_STATE_DIR`,
 *   `OPENSHRIMP_SECRETS_KEY_FILE`), when relative, become full paths from the caller's folder;
 * - so do the path flags (`--config-dir`, `--data-dir`, `--wifi-password-file`, `--from` unless
 *   it is an address), in both forms (`--flag value`, `--flag=value`), also after `--`;
 * - every command but `serve` then runs in the caller's folder (a path given as a plain argument
 *   reads as typed); `serve` stays in its release's folder.
 *
 * Without the launcher (a checkout, `bun run hub …`) nothing changes.
 */

export const CALLER_DIR_ENV = "OPENSHRIMP_CALLER_DIR";

const ENV_PATHS = [
  "OPENSHRIMP_CONFIG_DIR",
  "OPENSHRIMP_DATA_DIR",
  "OPENSHRIMP_STATE_DIR",
  "OPENSHRIMP_SECRETS_KEY_FILE",
] as const;
const PATH_FLAGS = ["--config-dir", "--data-dir", "--wifi-password-file", "--from"] as const;

const isAddress = (v: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v);

export function fromCaller(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  chdir: (dir: string) => void = (d) => process.chdir(d),
): string[] {
  const caller = env[CALLER_DIR_ENV];
  if (env.OPENSHRIMP_LAUNCHER !== "1" || !caller || !isAbsolute(caller)) return [...argv];
  const full = (v: string) => (v === "" || isAbsolute(v) || isAddress(v) ? v : resolve(caller, v));
  for (const name of ENV_PATHS) {
    const v = env[name];
    if (v) env[name] = full(v);
  }
  const out = [...argv];
  for (let i = 0; i < out.length; i++) {
    const a = out[i]!;
    for (const flag of PATH_FLAGS) {
      if (a === flag && i + 1 < out.length) out[i + 1] = full(out[i + 1]!);
      else if (a.startsWith(`${flag}=`)) out[i] = `${flag}=${full(a.slice(flag.length + 1))}`;
    }
  }
  const command = out.find((a) => !a.startsWith("-"));
  if (command !== "serve" && existsSync(caller)) {
    try {
      chdir(caller);
    } catch {
      // Gone or not ours: the paths above are full already.
    }
  }
  return out;
}
