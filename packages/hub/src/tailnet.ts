import type { Server, WebSocketHandler } from "bun";
import { isTailnetIPv4, JOIN_QUERY } from "@openshrimp/protocol";
import { isWildcard, type LanListen, type TailnetListen } from "./config.ts";
import type { Clock, Log } from "./hub.ts";
import { wantsV3, type DeviceSocketData } from "./lan.ts";

/**
 * The tailnet listener (`--tailnet`, #383): a third `Bun.serve`, on this machine's own Tailscale
 * IPv4 address, for shrimps away from home. Off by default. It answers one thing: a WebSocket
 * upgrade on `/device?v=3` from a node of this tailnet whose tags are exactly `tag:shrimp`.
 *
 * - **The address** must be one Tailscale says is this machine's (`tailscale status`), checked
 *   before it listens and every `TAILNET_CHECK_MS`. 100.64.0.0/10 is also what carriers use, so
 *   the range proves nothing. Any doubt (Tailscale stopped, no answer, another address) closes the
 *   listener; it comes back by itself. The rest of the hub never waits for it.
 * - **The peer** is looked up for every connection (`tailscale whois`) and again at every check
 *   while it is connected. No tag, another tag beside it, a node shared in from another
 *   tailnet, no answer: refused.
 * - **The link** is the encrypted one alone, in connect mode: no version 2, no pairing, no phone
 *   enrolment, no owner role. The device still has to know the hub's key and sign in with a
 *   paired one: the tailnet is an extra wall, not the lock.
 *
 * Everything else gets the same empty 404 as on the LAN listener.
 */

export const SHRIMP_TAG = "tag:shrimp";
/** How often the address and the connected peers are checked again. */
export const TAILNET_CHECK_MS = 30_000;
/** One `tailscale` call may take this long (it takes some 20 ms). */
export const TAILSCALE_TIMEOUT_MS = 4000;
/** Peers looked up at once; more are turned away (a shrimp tries again by itself). */
export const MAX_TAILNET_CHECKS = 4;

/** What the listener asks of Tailscale. Either throws or says no when it cannot tell. */
export interface Tailscale {
  /** This machine's own Tailscale addresses, while it is connected; else none. */
  addresses(): Promise<string[]>;
  /** The node at `ip` is a shrimp of this tailnet. */
  isShrimp(ip: string): Promise<boolean>;
}

/** `tailscale status --json`: this machine's addresses while its backend runs. */
export function ownAddresses(status: unknown): string[] {
  const s = status as { BackendState?: unknown; Self?: { TailscaleIPs?: unknown } } | null;
  const ips = s?.Self?.TailscaleIPs;
  if (s?.BackendState !== "Running" || !Array.isArray(ips)) return [];
  return ips.filter((i): i is string => typeof i === "string");
}

/** `tailscale whois --json <ip>`: the node owns `ip`, is ours, and has the one tag. */
export function isShrimpNode(whois: unknown, ip: string): boolean {
  const n = (
    whois as { Node?: { Tags?: unknown; Addresses?: unknown; Sharer?: unknown } | null } | null
  )?.Node;
  return (
    !!n &&
    Array.isArray(n.Tags) &&
    n.Tags.length === 1 &&
    n.Tags[0] === SHRIMP_TAG &&
    Array.isArray(n.Addresses) &&
    n.Addresses.includes(`${ip}/32`) &&
    !n.Sharer
  );
}

/** Where the command may be when a service's `PATH` does not have it. */
const PLACES = [
  "/run/current-system/sw/bin/tailscale",
  "/usr/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

/** Run `tailscale`: no shell, none of the hub's environment, killed after the time limit. */
export const runTailscale = async (
  args: string[],
  bin = Bun.which("tailscale") ?? PLACES.find((p) => Bun.which(p)),
  timeout = TAILSCALE_TIMEOUT_MS,
): Promise<string> => {
  if (!bin) throw new Error("tailscale is not installed");
  const { PATH = "", HOME = "" } = process.env;
  const p = Bun.spawn([bin, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { PATH, HOME },
    timeout,
    killSignal: "SIGKILL",
  });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  if (code !== 0) throw new Error("tailscale gave no answer");
  return out;
};

/** The machine's own `tailscale` command. */
export const tailscaleCli = (
  run: (args: string[]) => Promise<string> = runTailscale,
): Tailscale => ({
  addresses: async () => ownAddresses(JSON.parse(await run(["status", "--json", "--peers=false"]))),
  isShrimp: async (ip) => isShrimpNode(JSON.parse(await run(["whois", "--json", ip])), ip),
});

/** A wildcard LAN socket would also accept the legacy device protocol on the tailnet,
 * even at another port. Compare IPv6 literals in canonical form, including mapped IPv4. */
export function checkTailnetLan(listen: TailnetListen, lan: LanListen | null) {
  if (!lan) return;
  const host = lan.hostname;
  const ipv6 = (ip: string) => new URL(`http://[${ip}]/`).hostname;
  const overlaps = host.includes(":")
    ? [ipv6("::"), ipv6("::ffff:0.0.0.0"), ipv6(`::ffff:${listen.hostname}`)].includes(ipv6(host))
    : isWildcard(host) || host === listen.hostname;
  if (overlaps)
    throw new Error("--tailnet needs --lan to name a separate LAN address, even on another port");
}

export class TailnetListener {
  private server: Server<DeviceSocketData> | null = null;
  private readonly live = new Set<{ remote: string; close(): void }>();
  private checks = 0;
  private stopped = false;
  private cancel: (() => void) | null = null;
  private said = "";

  constructor(
    private readonly o: {
      listen: TailnetListen;
      /** The hub's own port: the default. */
      port: number;
      path: string;
      websocket: WebSocketHandler<DeviceSocketData>;
      clock: Clock;
      log: Log;
      /** The hub's throttled refusal log. */
      logRefusal: Log;
      tailscale?: Tailscale;
      /**
       * Tests only: bind here instead (no test has a Tailscale address), and take every
       * connection as coming from `source`.
       */
      test?: { hostname: string; source: () => string };
    },
  ) {
    if (!isTailnetIPv4(o.listen.hostname))
      throw new Error(`--tailnet: ${o.listen.hostname} is not a Tailscale IPv4 address`);
  }

  private get tailscale(): Tailscale {
    return this.o.tailscale ?? tailscaleCli();
  }

  /** `address:port` for a shrimp while the listener is up; else null. */
  get endpoint(): string | null {
    return this.server ? `${this.o.listen.hostname}:${this.server.port}` : null;
  }

  /** The first check, then one every `TAILNET_CHECK_MS`. Resolves after the first. */
  async start(): Promise<void> {
    if (this.stopped) return;
    await this.check();
    if (this.stopped) return;
    this.cancel?.();
    this.cancel = this.o.clock.later(TAILNET_CHECK_MS, () => void this.start());
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cancel?.();
    await this.down();
  }

  private say(line: string) {
    if (line === this.said) return;
    this.said = line;
    this.o.log(`tailnet: ${line}`);
  }

  private async down() {
    const s = this.server;
    this.server = null;
    this.live.clear();
    await s?.stop(true);
  }

  private async check() {
    const { hostname } = this.o.listen;
    const ours = await this.tailscale.addresses().catch(() => null);
    if (this.stopped) return;
    if (!ours?.includes(hostname)) {
      this.say(
        ours?.length
          ? `not listening: ${hostname} is not this machine's Tailscale address`
          : "not listening: Tailscale is not connected (or not installed); trying again",
      );
      return this.down();
    }
    if (!this.server) {
      try {
        this.server = this.listen();
      } catch (e) {
        return this.say(`not listening: ${(e as Error).message}; trying again`);
      }
      this.say(
        `listening on ${this.endpoint}: ${this.o.path}?v=3 only, for paired shrimps tagged ${SHRIMP_TAG}`,
      );
      return;
    }
    // A peer that lost its tag, or cannot be looked up, goes.
    await Promise.all(
      [...this.live].map(async (peer) => {
        if (await this.allowed(peer.remote)) return;
        this.o.logRefusal(`tailnet: closed ${peer.remote}: no longer a node tagged ${SHRIMP_TAG}`);
        peer.close();
      }),
    );
  }

  private async allowed(ip: string): Promise<boolean> {
    if (!isTailnetIPv4(ip) || ip === this.o.listen.hostname) return false;
    return this.tailscale.isShrimp(ip).catch(() => false);
  }

  private listen(): Server<DeviceSocketData> {
    const { o, live } = this;
    const peers = new WeakMap<object, { remote: string; close(): void }>();
    const nothing = () => new Response(null, { status: 404 });
    return Bun.serve<DeviceSocketData>({
      hostname: o.test?.hostname ?? o.listen.hostname,
      port: o.listen.port ?? o.port,
      fetch: async (req, srv) => {
        const url = new URL(req.url);
        const remote = o.test?.source() ?? srv.requestIP(req)?.address ?? "?";
        // The cheap refusals first: nothing below starts a program for a stranger's scan.
        if (
          url.pathname !== o.path ||
          req.method !== "GET" ||
          req.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
          req.headers.has("origin") ||
          !wantsV3(url) ||
          url.searchParams.has(JOIN_QUERY)
        )
          return nothing();
        if (this.checks >= MAX_TAILNET_CHECKS) {
          o.logRefusal(`tailnet: refused ${remote}: too many connections at once`);
          return nothing();
        }
        this.checks++;
        const ok = await this.allowed(remote).finally(() => this.checks--);
        if (!ok) {
          o.logRefusal(`tailnet: refused ${remote}: not a node tagged ${SHRIMP_TAG} alone`);
          return nothing();
        }
        // The listener may have closed while Tailscale was asked.
        if (this.server !== srv) return nothing();
        return srv.upgrade(req, { data: { remote, lan: true, tailnet: true, v3: true } })
          ? undefined
          : nothing();
      },
      websocket: {
        ...o.websocket,
        open(ws) {
          const peer = { remote: ws.data.remote, close: () => ws.close(4000, "") };
          peers.set(ws.data, peer);
          live.add(peer);
          return o.websocket.open?.(ws);
        },
        close(ws, code, reason) {
          const peer = peers.get(ws.data);
          if (peer) live.delete(peer);
          return o.websocket.close?.(ws, code, reason);
        },
      },
    });
  }
}
