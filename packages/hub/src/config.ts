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

/**
 * Where the hub keeps what must survive a restart (apps, their stores, schedules), apart from
 * the config dir: `--data-dir`, else `OPENSHRIMP_DATA_DIR`, else `$XDG_DATA_HOME/openshrimp`,
 * else `~/.local/share/openshrimp`. Layout: see `openData` in data.ts.
 */
export function dataDir(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (flag) return flag;
  if (env.OPENSHRIMP_DATA_DIR) return env.OPENSHRIMP_DATA_DIR;
  const base = env.XDG_DATA_HOME || join(homedir(), ".local", "share");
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

/**
 * Extra host names the hub answers to (`--allow-host`, repeatable, and `OPENSHRIMP_ALLOW_HOSTS`,
 * comma-separated): an opt-in for a reverse proxy such as `tailscale serve`, which forwards to
 * 127.0.0.1 but keeps the public name in `Host` and `Origin`. Names only (no scheme, port or
 * path), exact match, no wildcards. The hub still binds 127.0.0.1.
 */
export function allowedHosts(
  flags: string[] = [],
  env: Record<string, string | undefined> = process.env,
): string[] {
  const raw = [...flags, ...(env.OPENSHRIMP_ALLOW_HOSTS ?? "").split(",")]
    .map((h) => h.trim())
    .filter(Boolean);
  const out = new Set<string>();
  for (const h of raw) {
    if (
      !/^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        h,
      )
    )
      throw new Error(
        `not a host name: "${h}" (give the name only, e.g. device.example.ts.net: no scheme, port, path or wildcard)`,
      );
    out.add(h.toLowerCase());
  }
  return [...out];
}

/** Where the built design lab lives (`bun run lab:build`); `OPENSHRIMP_LAB_DIR` overrides. */
export const DEFAULT_LAB_DIR = join(import.meta.dir, "..", "..", "lab", "dist");

/**
 * Whether `show` carries the whole widget JSON Schema and design prompt in the tool list
 * (`--mcp-full-schema`, or `OPENSHRIMP_MCP_FULL_SCHEMA=1`): about 7,400 tokens in every
 * assistant session, for clients that want it up front. Off by default: the brief and the
 * `guide` tool teach the same, and the hub validates every widget either way.
 */
export function mcpFullSchema(
  flag = false,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    flag || ["1", "true", "yes"].includes((env.OPENSHRIMP_MCP_FULL_SCHEMA ?? "").toLowerCase())
  );
}
