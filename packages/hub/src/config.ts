import { homedir } from "node:os";
import { join } from "node:path";

/** The hub listens here unless `--port` or `OPENSHRIMP_PORT` says otherwise. */
export const DEFAULT_PORT = 7970;
/** Loopback only: nothing listens beyond this machine (principle 5). Not configurable. */
export const HOST = "127.0.0.1";

/**
 * Where tokens (and later settings) live, outside the repo: `--config-dir`, else
 * `OPENSHRIMP_CONFIG_DIR`, else `$XDG_CONFIG_HOME/openshrimp`, else `~/.config/openshrimp`.
 */
export function configDir(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (flag) return flag;
  if (env.OPENSHRIMP_CONFIG_DIR) return env.OPENSHRIMP_CONFIG_DIR;
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "openshrimp");
}

export function resolvePort(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = flag ?? env.OPENSHRIMP_PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`not a port: ${raw}`);
  return port;
}
