import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { isTailnetIPv4 } from "@openshrimp/protocol";
import { AGENTS_VIEWS, type AgentsView } from "./agents.ts";
import { WIDGET_ORDERS, type WidgetOrder } from "./order.ts";

/** The hub listens here unless `--port` or `OPENSHRIMP_PORT` says otherwise. */
export const DEFAULT_PORT = 7970;
/**
 * Loopback: everything (MCP, the agents API, the lab, `/device`) listens here (principle 5). Not
 * configurable. The one opt-in beyond it is the LAN listener (`lanListen`), which serves
 * `/device` alone, to paired devices only.
 */
export const HOST = "127.0.0.1";

/** Where the LAN listener binds: an IP address, and a port (default: the hub's own port). */
export interface LanListen {
  hostname: string;
  port?: number;
}

/**
 * `--lan <address>[:port]` (env `OPENSHRIMP_LAN`): also listen on this address, for devices on
 * the LAN. An IP literal (`192.0.2.10`, `192.0.2.10:7970`, `[2001:db8::10]:7970`, or a wildcard
 * `0.0.0.0` / `::` with a port of its own); no host names. Off (null) when unset.
 */
export function lanListen(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): LanListen | null {
  const raw = (flag ?? env.OPENSHRIMP_LAN ?? "").trim();
  if (raw === "") return null;
  let host = raw;
  let port: string | undefined;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(raw);
  if (bracketed) [, host, port] = bracketed as unknown as [string, string, string | undefined];
  else if (raw.split(":").length === 2) [host, port] = raw.split(":") as [string, string];
  const bad = () =>
    new Error(
      `--lan: "${raw}" is not <address>[:port] (an IP address such as 192.0.2.10 or 192.0.2.10:7970; IPv6 in brackets with a port)`,
    );
  if (!isIP(host!)) throw bad();
  if (port === undefined) return { hostname: host! };
  const n = Number(port);
  if (!/^\d+$/.test(port) || n < 0 || n > 65535) throw bad();
  return { hostname: host!, port: n };
}

/** `0.0.0.0` and `::` (every address): such a listener can't share the loopback listener's port. */

/** Where the tailnet listener binds: this machine's Tailscale IPv4 address (tailnet.ts). */
export type TailnetListen = LanListen;

/**
 * `--tailnet <address>[:port]` (env `OPENSHRIMP_TAILNET`): also listen on this machine's own
 * Tailscale IPv4 address, for shrimps away from home (tailnet.ts). The port defaults to the
 * hub's own. Off (null) when unset. Anything but an address in Tailscale's range refuses to
 * start; that it is this machine's is asked of Tailscale before the hub listens there.
 */
export function tailnetListen(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): TailnetListen | null {
  const raw = (flag ?? env.OPENSHRIMP_TAILNET ?? "").trim();
  if (raw === "" && flag === undefined) return null;
  const m = /^([\d.]+)(?::([1-9]\d{0,4}))?$/.exec(raw);
  const port = m?.[2] === undefined ? undefined : Number(m[2]);
  if (!m || !isTailnetIPv4(m[1]!) || (port !== undefined && port > 65535))
    throw new Error(
      `--tailnet: "${raw}" is not <address>[:port] with this machine's Tailscale IPv4 address (tailscale ip -4)`,
    );
  return { hostname: m[1]!, ...(port !== undefined ? { port } : {}) };
}

/** `--agents-done-after <minutes>` (or the env) in ms; undefined: the hub's default. */
export function agentsDoneAfter(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const raw = (flag ?? env.OPENSHRIMP_AGENTS_DONE_AFTER ?? "").trim();
  if (raw === "") return undefined;
  const n = Number(raw);
  if (!/^\d+(\.\d+)?$/.test(raw) || !Number.isFinite(n))
    throw new Error(
      `--agents-done-after: "${raw}" is not a number of minutes (0 keeps finished agents)`,
    );
  return Math.round(n * 60_000);
}

/**
 * `--voice-idle <minutes>` (or `OPENSHRIMP_VOICE_IDLE`): the speech worker stops this long after
 * its last use (default 10; ~1 GB comes back). In ms; undefined: the default.
 */
export function voiceIdle(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const raw = (flag ?? env.OPENSHRIMP_VOICE_IDLE ?? "").trim();
  if (raw === "") return undefined;
  const n = Number(raw);
  if (!/^\d+(\.\d+)?$/.test(raw) || !Number.isFinite(n) || n <= 0)
    throw new Error(`--voice-idle: "${raw}" is not a number of minutes above 0`);
  return Math.round(n * 60_000);
}

/**
 * `--agents-order attention|fixed` (or `OPENSHRIMP_AGENTS_ORDER`): how the agents are ordered on
 * the screen (order.ts; #86, ADR 0011). Default `attention`: what needs the user first; `fixed`
 * keeps them by arrival, as every other widget. A bad flag refuses to start, as every flag does.
 * A bad environment value falls back to the default with a warning instead (unlike the hub's
 * other variables, which refuse): a typo in a service's environment must not turn into a restart
 * loop that takes the whole hub down over the order of the agents.
 */
export function agentsOrder(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
  warn: (line: string) => void = () => {},
): WidgetOrder {
  const known = (v: string): v is WidgetOrder => (WIDGET_ORDERS as readonly string[]).includes(v);
  const choices = WIDGET_ORDERS.join(" or ");
  if (flag !== undefined) {
    const raw = flag.trim();
    if (!known(raw)) throw new Error(`--agents-order: "${raw}" is not ${choices}`);
    return raw;
  }
  const raw = (env.OPENSHRIMP_AGENTS_ORDER ?? "").trim();
  if (raw === "") return "attention";
  if (known(raw)) return raw;
  warn(`OPENSHRIMP_AGENTS_ORDER: "${raw}" is not ${choices}; the agents are ordered by attention`);
  return "attention";
}

/**
 * `--agents-view each|grid` (or `OPENSHRIMP_AGENTS_VIEW`): how the agents are shown (agents.ts,
 * #215, #307). Default `each`: one widget per agent; `grid`: one grid per project, and an ask
 * widget per open question. The flag wins over the environment. Any other value refuses to start
 * with the values it takes, from the flag and from the environment alike: unlike the order, the
 * view changes what the screen holds, and a typo must not quietly give the other one.
 * `grid-per-project` (the name it was reserved under) is refused with a word that it is `grid`.
 */
export function agentsView(
  flag?: string,
  env: Record<string, string | undefined> = process.env,
): AgentsView {
  const from = flag !== undefined ? "--agents-view" : "OPENSHRIMP_AGENTS_VIEW";
  const raw = (flag ?? env.OPENSHRIMP_AGENTS_VIEW ?? "").trim();
  if (raw === "" && flag === undefined) return "each";
  if ((AGENTS_VIEWS as readonly string[]).includes(raw)) return raw as AgentsView;
  const choices = `${AGENTS_VIEWS.join(" (one widget per agent, the default) or ")} (one grid per project)`;
  if (raw === "grid-per-project")
    throw new Error(`${from}: "${raw}" is "grid" now (one grid per project); use ${choices}`);
  throw new Error(`${from}: "${raw}" is not ${choices}`);
}

export const isWildcard = (hostname: string) => hostname === "0.0.0.0" || hostname === "::";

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

/**
 * What belongs to this machine and must not travel with the config dir: by default the secret
 * store's key file (secrets/file.ts). `OPENSHRIMP_STATE_DIR`, else `$XDG_STATE_HOME/openshrimp`,
 * else `~/.local/state/openshrimp`.
 */
export function stateDir(env: Record<string, string | undefined> = process.env): string {
  if (env.OPENSHRIMP_STATE_DIR) return env.OPENSHRIMP_STATE_DIR;
  const base = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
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

/** Where the built phone app lives (`bun run app:build`); `OPENSHRIMP_APP_DIR` overrides. */
export const DEFAULT_APP_DIR = join(import.meta.dir, "..", "..", "app", "dist");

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
