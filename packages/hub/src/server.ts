import type { Server, ServerWebSocket } from "bun";
import { Agents } from "./agents.ts";
import { watchRequests } from "./apps/admin.ts";
import { BUILTIN_APPS, installBuiltins } from "./apps/builtins.ts";
import { AppRuntime } from "./apps/runtime.ts";
import { HOST } from "./config.ts";
import { openData, type Data } from "./data.ts";
import { Hub, systemClock, tokenOwner, type Clock, type DeviceHandle, type Log } from "./hub.ts";
import { handleMcp } from "./mcp.ts";
import { AppTools } from "./mcp-apps.ts";
import { hasLab, serveStatic } from "./static.ts";
import { bearerToken, type TokenStore } from "./tokens.ts";

export const DEVICE_PATH = "/device";
export const MCP_PATH = "/mcp";
export const AGENTS_PATH = "/api/agents/";

/**
 * `openshrimp serve`: one HTTP server on 127.0.0.1.
 *
 *   GET  /health            liveness and counts, no auth (nothing secret in it)
 *   GET  /, /assets/...     the built design lab (the simulator), when `labDir` holds a build
 *   WS   /device            the device protocol (the simulator, later a board on the LAN)
 *   POST /mcp               MCP, streamable HTTP, stateless; bearer token (the compose tools
 *                           need the token's compose grant; a watched token sees none)
 *   PUT  /api/agents/:id    agent status from harness hooks; bearer token
 *   DELETE /api/agents/:id
 *
 * Safe by default (principle 5): loopback only; every request must name a loopback host (no DNS
 * rebinding) and, if a browser sent it, come from a loopback origin (no drive-by pages). MCP and
 * the API need a token. The device socket is unauthenticated in wave 1 (see docs/agents/hub.md).
 *
 * `allowHosts` is the one opt-in: exact host names (no wildcards) that also pass the Host and
 * Origin checks, for a reverse proxy on this machine (`tailscale serve`) that forwards to
 * 127.0.0.1 with its public name in `Host`. The hub still binds loopback only.
 */

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `localhost:7970` → true; so is a name in `allowed` (exact, lower case). Any other: refused. */
export function isLoopbackHost(host: string | null, allowed: readonly string[] = []): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_NAMES.has(name) || allowed.includes(name);
}

/** No Origin (not a browser) or a page on a loopback (or allowed) host, e.g. the design lab's. */
export function isLoopbackOrigin(origin: string | null, allowed: readonly string[] = []): boolean {
  if (origin === null) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHost(u.host, allowed);
  } catch {
    return false;
  }
}

export interface ServeOptions {
  port: number;
  tokens: TokenStore;
  log?: Log;
  clock?: Clock;
  version?: string;
  /** Extra host names to answer to (a reverse proxy); see `allowedHosts` in config.ts. */
  allowHosts?: string[];
  /** The built design lab to serve at `/`; nothing is served when it has no `index.html`. */
  labDir?: string;
  /** The data dir (data.ts): apps, stores, schedules. Without one nothing is kept. */
  dataDir?: string;
  /** The zone for wall-clock schedules; the hub's local zone by default. */
  timeZone?: string;
  /** Install the built-in apps (Reminders); true by default. */
  builtins?: boolean;
  /** `show` with the whole widget schema in the tool list (config.ts `mcpFullSchema`). */
  mcpFullSchema?: boolean;
}

export interface Serving {
  hub: Hub;
  port: number;
  url: string;
  /** The design lab is served at `/`. */
  labServed: boolean;
  /** What survives a restart; null without a data dir. */
  data: Data | null;
  /** The apps runtime; null without a data dir (apps need somewhere to live). */
  apps: AppRuntime | null;
  /** Resolves once the built-in apps are installed or upgraded. */
  ready: Promise<void>;
  stop(): Promise<void>;
}

type SocketData = { handle?: DeviceHandle; remote: string };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

export function serve(opts: ServeOptions): Serving {
  const log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const clock = opts.clock ?? systemClock;
  const hub = new Hub({ clock, log, version: opts.version });
  const agents = new Agents(hub, clock);
  const data = opts.dataDir
    ? openData(opts.dataDir, { clock, log, timeZone: opts.timeZone })
    : null;
  // Apps come back first (their schedule handlers too), then the scheduler fires what is due,
  // including what came due while the hub was down (once, late).
  // Built-in ids are reserved from the start: no app can take "reminders" before it installs.
  const builtins = opts.builtins !== false ? BUILTIN_APPS.map((b) => b.id) : [];
  const apps = data ? new AppRuntime({ hub, data, clock, log, builtins }) : null;
  apps?.start();
  data?.schedules.start();
  const appTools = apps ? new AppTools(apps, hub, clock) : null;
  // Built-in apps are kept (validated and test-run) in the background; then requests the CLI
  // queued while no hub ran are applied, and new ones are looked for every second.
  let stopRequests = () => {};
  let stopping = false;
  const ready = (async () => {
    if (!apps || !opts.dataDir) return;
    if (opts.builtins !== false) await installBuiltins(apps, log);
    if (!stopping) stopRequests = watchRequests(opts.dataDir, apps, log);
  })();
  const allowed = (opts.allowHosts ?? []).map((h) => h.toLowerCase());
  for (const h of allowed)
    log(
      `WARNING: --allow-host ${h}: the device endpoint has no authentication yet: anyone who can reach ${h} can see the screen and answer asks`,
    );
  const labDir = opts.labDir && hasLab(opts.labDir) ? opts.labDir : null;

  const authenticate = (req: Request, what: string) => {
    const token = bearerToken(req.headers);
    const record = token ? opts.tokens.verify(token) : null;
    if (!record) log(`refused ${what}: ${token ? "unknown token" : "no token"}`);
    return record;
  };
  const unauthorized = () =>
    json({ error: "missing or invalid bearer token" }, 401, {
      "WWW-Authenticate": 'Bearer realm="openshrimp"',
    });

  const server: Server<SocketData> = Bun.serve<SocketData>({
    hostname: HOST,
    port: opts.port,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (!isLoopbackHost(req.headers.get("host"), allowed))
        return json({ error: "this hub only answers to localhost" }, 403);
      const origin = req.headers.get("origin");
      if (!isLoopbackOrigin(origin, allowed)) {
        log(`refused ${url.pathname} from origin ${origin}`);
        return json({ error: "only pages on this machine may talk to the hub" }, 403);
      }
      const path = url.pathname;

      if (path === "/health" && req.method === "GET")
        return json({
          ok: true,
          service: "openshrimp-hub",
          version: hub.version,
          devices: hub.connectedDevices().length,
          widgets: hub.ids().length,
        });

      if (path === DEVICE_PATH) {
        const remote = srv.requestIP(req)?.address ?? "?";
        if (srv.upgrade(req, { data: { remote } })) return undefined;
        return json({ error: "a WebSocket upgrade is expected here" }, 426);
      }

      if (path === MCP_PATH) {
        const record = authenticate(req, "mcp");
        if (!record) return unauthorized();
        srv.timeout(req, 0); // an `ask` waits for the user
        return handleMcp(hub, req, {
          owner: tokenOwner(record.name),
          compose: record.grants.includes("compose"),
          log,
          apps: appTools,
          fullSchema: opts.mcpFullSchema,
        });
      }

      if (path.startsWith(AGENTS_PATH)) {
        const id = decodeURIComponent(path.slice(AGENTS_PATH.length));
        const record = authenticate(req, "api");
        if (!record) return unauthorized();
        if (req.method === "PUT" || req.method === "POST") {
          let body: unknown;
          try {
            body = await req.json();
          } catch {
            return json({ error: "the body is not JSON" }, 400);
          }
          const r = agents.report(id, body);
          return r.ok ? json({ widget: r.widget }) : json({ error: r.error }, 400);
        }
        if (req.method === "DELETE") {
          agents.remove(id);
          return new Response(null, { status: 204 });
        }
        return json({ error: "use PUT or DELETE" }, 405, { Allow: "PUT, POST, DELETE" });
      }

      if (labDir) {
        const file = serveStatic(labDir, req, path);
        if (file) return file;
      }
      return json({ error: "not found" }, 404);
    },
    websocket: {
      maxPayloadLength: 4096,
      open(ws: ServerWebSocket<SocketData>) {
        ws.data.handle = hub.connect({
          send: (text) => void ws.send(text),
          close: (code, reason) => ws.close(code, reason),
          remote: ws.data.remote,
        });
      },
      message(ws, message) {
        ws.data.handle?.receive(typeof message === "string" ? message : message.toString());
      },
      close(ws) {
        ws.data.handle?.closed();
      },
    },
  });

  const port = server.port!;
  return {
    hub,
    port,
    url: `http://${HOST}:${port}`,
    labServed: labDir !== null,
    data,
    apps,
    ready,
    async stop() {
      stopping = true;
      await ready.catch(() => {});
      stopRequests();
      await data?.schedules.stop();
      await apps?.stop();
      agents.close();
      hub.close();
      await server.stop(true);
    },
  };
}
