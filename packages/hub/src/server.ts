import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { Agents, AGENTS_OWNER } from "./agents.ts";
import { watchRequests } from "./apps/admin.ts";
import { BRAIN_OWNER, Brains, type BrainsOptions } from "./brain/index.ts";
import { BUILTIN_APPS, installBuiltins } from "./apps/builtins.ts";
import { AppRuntime } from "./apps/runtime.ts";
import { HOST, type LanListen } from "./config.ts";
import { openData, type Data } from "./data.ts";
import type { WidgetOrder } from "./order.ts";
import type { DeviceDirectory } from "./device-auth.ts";
import { Hub, systemClock, tokenOwner, type Clock, type Log } from "./hub.ts";
import { handleMcp } from "./mcp.ts";
import { AppTools } from "./mcp-apps.ts";
import { listenLan, type DeviceSocketData } from "./lan.ts";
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
 *   WS   /device            the device protocol (the simulator; a board signs in)
 *   POST /mcp               MCP, streamable HTTP, stateless; bearer token (the compose tools
 *                           need the token's compose grant; a watched token sees none)
 *                           (the hub's own brain gets a token of its own, brain/index.ts)
 *   PUT  /api/agents/:id    agent status from harness hooks; bearer token
 *   GET  /api/agents/:id    its state and an ask's answer
 *   DELETE /api/agents/:id
 *
 * Safe by default (principle 5): loopback only; every request must name a loopback host (no DNS
 * rebinding) and, if a browser sent it, come from a loopback origin (no drive-by pages). MCP and
 * the API need a token. A device that signs in is checked; an unsigned one (the simulator) gets in
 * on loopback only, until it pairs in step 2 (ADR 0009, docs/agents/hub.md).
 *
 * `lan` is the opt-in beyond loopback: a second listener with `/device` alone, for paired
 * devices with a valid signature only (`lan.ts`).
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
  /** A done or failed agent leaves this long after it finished (default ten minutes; 0 keeps it). */
  agentsDoneAfterMs?: number;
  /** How the agents are ordered (order.ts; default `attention`, ADR 0011). */
  agentsOrder?: WidgetOrder;
  /** Install the built-in apps (Reminders); true by default. */
  builtins?: boolean;
  /** `show` with the whole widget schema in the tool list (config.ts `mcpFullSchema`). */
  mcpFullSchema?: boolean;
  /** Paired devices and the hub id (a `DeviceStore`; default: nobody paired). */
  devices?: DeviceDirectory & { watch?(onChange: () => void): () => void };
  /** Also listen here for devices (`--lan`): `/device` only, paired devices only. */
  lan?: LanListen | null;
  /** Temporary (#34, until the pairing task (D4, to be filed)): unsigned devices get in on the LAN listener too. */
  lanAllowUnsigned?: boolean;
  /** How long a failed sign-in waits before its answer (default 1 s; tests shorten it). */
  signInFailDelayMs?: number;
  /** Tests: the brain for a role (`brain.json` in the config dir still decides which roles). */
  makeBrain?: BrainsOptions["make"];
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
  /** The LAN listener's device URL, when `lan` was given. */
  lanUrl: string | null;
  /** The brains (`brain.json`): each role's brain, its status, the brain's MCP token. */
  brains: Brains;
  stop(): Promise<void>;
}

type SocketData = DeviceSocketData;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

export function serve(opts: ServeOptions): Serving {
  const log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const clock = opts.clock ?? systemClock;
  const hub = new Hub({
    clock,
    log,
    version: opts.version,
    devices: opts.devices,
    lanAllowUnsigned: opts.lanAllowUnsigned,
    signInFailDelayMs: opts.signInFailDelayMs,
    order: opts.agentsOrder ? { [AGENTS_OWNER]: opts.agentsOrder } : {},
  });
  const data = opts.dataDir
    ? openData(opts.dataDir, { clock, log, timeZone: opts.timeZone })
    : null;
  // Reported agents come back first (with a data dir), as they were before the restart.
  const agents = new Agents(hub, clock, {
    doneAfterMs: opts.agentsDoneAfterMs,
    log,
    store: data?.agents,
  });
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
      `WARNING: --allow-host ${h}: unsigned devices (the simulator) get in on loopback: anyone who can reach ${h} can see the screen and answer asks`,
    );
  const labDir = opts.labDir && hasLab(opts.labDir) ? opts.labDir : null;
  // The brains start on first use; they reach the hub's MCP server on the port we listen on.
  let mcpUrl = "";
  const brains = new Brains({
    configDir: opts.tokens.dir,
    dataDir: opts.dataDir ?? null,
    mcpUrl: () => mcpUrl,
    log,
    make: opts.makeBrain,
  });

  const authenticate = (req: Request, what: string) => {
    const token = bearerToken(req.headers);
    const record = token ? opts.tokens.verify(token) : null;
    if (!record) log(`refused ${what}: ${token ? "unknown token" : "no token"}`);
    return record;
  };
  /** MCP callers: a user's token, or the hub's own brain (its token lives in memory only). */
  const mcpCaller = (req: Request) => {
    const token = bearerToken(req.headers);
    if (token && brains.isBrainToken(token)) return { owner: BRAIN_OWNER, compose: true };
    const record = authenticate(req, "mcp");
    return record
      ? { owner: tokenOwner(record.name), compose: record.grants.includes("compose") }
      : null;
  };
  const unauthorized = () =>
    json({ error: "missing or invalid bearer token" }, 401, {
      "WWW-Authenticate": 'Bearer realm="openshrimp"',
    });

  const websocket: WebSocketHandler<SocketData> = {
    maxPayloadLength: 4096,
    open(ws: ServerWebSocket<SocketData>) {
      ws.data.handle = hub.connect({
        send: (text) => void ws.send(text),
        close: (code, reason) => ws.close(code, reason),
        remote: ws.data.remote,
        lan: ws.data.lan,
      });
    },
    message(ws, message) {
      ws.data.handle?.receive(typeof message === "string" ? message : message.toString());
    },
    close(ws) {
      ws.data.handle?.closed();
    },
  };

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
          brain: Object.fromEntries(
            Object.entries(brains.status()).map(([role, st]) => [role, st.state]),
          ),
        });

      if (path === DEVICE_PATH) {
        const remote = srv.requestIP(req)?.address ?? "?";
        if (srv.upgrade(req, { data: { remote, lan: false } })) return undefined;
        return json({ error: "a WebSocket upgrade is expected here" }, 426);
      }

      if (path === MCP_PATH) {
        const caller = mcpCaller(req);
        if (!caller) return unauthorized();
        srv.timeout(req, 0); // an `ask` waits for the user
        return handleMcp(hub, req, {
          ...caller,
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
        if (req.method === "GET") {
          const status = agents.status(id);
          return status ? json(status) : json({ error: `no agent "${id}"` }, 404);
        }
        if (req.method === "DELETE") {
          agents.remove(id);
          return new Response(null, { status: 204 });
        }
        return json({ error: "use PUT, GET or DELETE" }, 405, { Allow: "PUT, POST, GET, DELETE" });
      }

      if (labDir) {
        const file = serveStatic(labDir, req, path);
        if (file) return file;
      }
      return json({ error: "not found" }, 404);
    },
    websocket,
  });

  const port = server.port!;
  mcpUrl = `http://${HOST}:${port}${MCP_PATH}`;
  let lan: Server<SocketData> | null = null;
  if (opts.lan) {
    try {
      lan = listenLan({
        listen: opts.lan,
        loopbackPort: port,
        path: DEVICE_PATH,
        websocket,
        log,
        logRefusal: (l) => hub.logRefusal(l),
      });
    } catch (e) {
      stopping = true;
      stopRequests();
      void brains.stop();
      void data?.schedules.stop();
      void apps?.stop();
      agents.close();
      hub.close();
      void server.stop(true);
      throw e;
    }
    log(
      `LAN listener on ${opts.lan.hostname}:${lan.port}: ${DEVICE_PATH} only, paired devices only. WARNING: the link is not encrypted yet; use it on a network you trust`,
    );
    if (opts.lanAllowUnsigned)
      log(
        "WARNING: --lan-allow-unsigned: ANY device on the network can connect unsigned, see the screen and answer asks. A development switch for the firmware's first link check; it goes away with the pairing task (D4, to be filed)",
      );
  }
  const stopWatching = opts.devices?.watch?.(() => hub.recheckDevices()) ?? (() => {});
  const lanHost = opts.lan?.hostname.includes(":") ? `[${opts.lan.hostname}]` : opts.lan?.hostname;
  return {
    hub,
    port,
    url: `http://${HOST}:${port}`,
    labServed: labDir !== null,
    data,
    apps,
    ready,
    lanUrl: lan ? `ws://${lanHost}:${lan.port}${DEVICE_PATH}` : null,
    brains,
    async stop() {
      stopping = true;
      stopWatching();
      await brains.stop();
      await ready.catch(() => {});
      stopRequests();
      await data?.schedules.stop();
      await apps?.stop();
      agents.close();
      hub.close();
      await Promise.all([server.stop(true), lan?.stop(true)]);
    },
  };
}
