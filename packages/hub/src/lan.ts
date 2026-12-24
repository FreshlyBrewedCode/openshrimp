import type { Server, WebSocketHandler } from "bun";
import { JOIN_QUERY } from "@openshrimp/protocol";
import { isWildcard, type LanListen } from "./config.ts";
import type { DeviceHandle, Log } from "./hub.ts";
import type { HubLinkSession } from "./secure-link.ts";

/**
 * The LAN listener (`--lan`): a second `Bun.serve` on the given address that serves the device
 * socket and nothing else. MCP, the agents API, `/health` and the lab stay loopback-only.
 *
 * - Only `GET /device` with a WebSocket upgrade is answered; every other request gets an empty
 *   404, so a scan learns nothing but "something listens".
 * - A request with an `Origin` header is a browser, never a device: refused (an empty 404). That
 *   stops pages on the LAN from reaching it through someone's browser.
 * - No Host check: a device addresses the hub by IP. What lets a device in is its signature,
 *   checked by the hub on `hello` (connections from here are marked `lan`).
 * - `/device?v=3` is protocol version 3, the encrypted link (`secure-link.ts`, ADR 0010); plain
 *   `/device` is version 2, the clear-text link today's released firmware speaks.
 */

/** What each device socket carries, on either listener. */
export interface DeviceSocketData {
  handle?: DeviceHandle;
  remote: string;
  /** It came in on the LAN listener. */
  lan: boolean;
  /** It came in on the tailnet listener (tailnet.ts); `lan` is true too. */
  tailnet?: boolean;
  /** It came in on the loopback listener under an `--allow-host` name (through a proxy). */
  proxied?: boolean;
  /** It showed the hub's local key (a tool on this machine: `voice say`). */
  localTool?: boolean;
  /** It asked for protocol version 3 (`/device?v=3`): the encrypted link. */
  v3?: boolean;
  /** `/device?v=3&join`: a phone's enrolment (secure-link.ts). */
  join?: boolean;
  /** The version 3 session (the handshake, then the encryption), set when the socket opens. */
  secure?: HubLinkSession;
}

/** A device asking for the encrypted link (protocol version 3) says so in the URL. */
export const wantsV3 = (url: URL): boolean => url.searchParams.get("v") === "3";

export function listenLan(opts: {
  listen: LanListen;
  /** The loopback listener's port: the default, and a wildcard must not share it. */
  loopbackPort: number;
  path: string;
  websocket: WebSocketHandler<DeviceSocketData>;
  log: Log;
  /** Where refusals go (default `log`): the hub's throttled one. */
  logRefusal?: Log;
}): Server<DeviceSocketData> {
  const port = opts.listen.port ?? opts.loopbackPort;
  if (isWildcard(opts.listen.hostname) && port === opts.loopbackPort)
    throw new Error(
      `--lan ${opts.listen.hostname} would take port ${port} from the loopback listener: give it a port of its own (--lan ${opts.listen.hostname === "::" ? "[::]" : opts.listen.hostname}:<port>) or the LAN address itself`,
    );
  const nothing = () => new Response(null, { status: 404 });
  try {
    return Bun.serve<DeviceSocketData>({
      hostname: opts.listen.hostname,
      port,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname !== opts.path || req.method !== "GET") return nothing();
        const remote = srv.requestIP(req)?.address ?? "?";
        if (req.headers.get("origin") !== null) {
          (opts.logRefusal ?? opts.log)(
            `LAN: refused ${url.pathname} from ${remote}: a browser (Origin header)`,
          );
          return nothing();
        }
        if (
          srv.upgrade(req, {
            data: {
              remote,
              lan: true,
              ...(wantsV3(url) ? { v3: true } : {}),
              ...(wantsV3(url) && url.searchParams.has(JOIN_QUERY) ? { join: true } : {}),
            },
          })
        )
          return undefined;
        return nothing();
      },
      websocket: opts.websocket,
    });
  } catch (e) {
    throw new Error(
      `--lan: cannot listen on ${opts.listen.hostname}:${port} (${(e as Error).message}); is the address this machine's and the port free?`,
    );
  }
}
