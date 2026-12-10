import type { Clock } from "./hub.ts";
import type {
  NewDevice,
  Pairing,
  PairingEvent,
  PairingFlow,
  PairingSecret,
  PendingPairing,
} from "./pairing.ts";

/**
 * The CLI's pairing flow over loopback (#125): `openshrimp device pair` reaches the running hub
 * with its **local key** (`<data dir>/brain/say.key`, the one `openshrimp say` uses), on
 * `127.0.0.1` only. The typed code travels in a request body over loopback: never in a URL, a
 * log line or a process list.
 *
 *   POST   /api/pair             {keepOpen?}  open the window          → {until, hubId}
 *   GET    /api/pair/events?after=n&wait=ms   what happened since n (long poll, also the
 *                                             CLI's heartbeat)        → {events, open}
 *   POST   /api/pair/code        {code}       the six digits typed     → {ok}  (409: no shrimp asks)
 *   POST   /api/pair/name        {name}       stored under this name   → {ok}  (409: nothing to name)
 *   DELETE /api/pair                          close the window (Ctrl-C, the command ended)
 *   GET    /api/pair/hub                      the hub's id and its LAN listener's device URL
 *                                             (`device setup` proposes it to the shrimp)
 *                                                                     → {hubId, lanUrl}
 *
 * `LoopbackFlow` is the `PairingFlow` behind it: the core asks it for the secret and the name;
 * it hands the core what the CLI posts. When the CLI stops asking for events for
 * `FLOW_IDLE_MS` (it died), the window closes: "the window closes when the command ends".
 */

export const PAIR_PATH = "/api/pair";
/** The window closes when the CLI has not polled for this long. */
export const FLOW_IDLE_MS = 30_000;
/** The longest a poll waits for news. */
export const MAX_WAIT_MS = 15_000;

type Numbered = PairingEvent & { n: number };

export class LoopbackFlow implements PairingFlow {
  readonly events: Numbered[] = [];
  private waiters: (() => void)[] = [];
  private secretWaiter: { resolve: (s: PairingSecret) => void } | null = null;
  private nameWaiter: { device: NewDevice; resolve: (name: string) => void } | null = null;
  private cancelIdle: () => void = () => {};
  closed = false;

  constructor(
    private readonly clock: Clock,
    private readonly onIdle: () => void,
  ) {
    this.touch();
  }

  /** The CLI asked: it is still there. */
  touch() {
    this.cancelIdle();
    if (this.closed) return;
    this.cancelIdle = this.clock.later(FLOW_IDLE_MS, () => this.onIdle());
  }

  // ---------- PairingFlow (the core's side) ----------

  secret(_pending: PendingPairing, signal: AbortSignal): Promise<PairingSecret> {
    return new Promise((resolve, reject) => {
      this.secretWaiter = { resolve };
      signal.addEventListener("abort", () => {
        if (this.secretWaiter?.resolve === resolve) this.secretWaiter = null;
        reject(new Error("ended"));
      });
    });
  }

  name(device: NewDevice, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      this.nameWaiter = { device, resolve };
      signal.addEventListener("abort", () => {
        if (this.nameWaiter?.resolve === resolve) this.nameWaiter = null;
        reject(new Error("ended"));
      });
    });
  }

  report(event: PairingEvent) {
    this.events.push({ ...event, n: this.events.length + 1 });
    if (event.kind === "closed") {
      this.closed = true;
      this.cancelIdle();
    }
    for (const w of this.waiters.splice(0)) w();
  }

  // ---------- the CLI's side ----------

  /** The six digits for the shrimp asking now; false when none asks for a code. */
  code(digits: string): boolean {
    const w = this.secretWaiter;
    if (!w) return false;
    this.secretWaiter = null;
    w.resolve({ via: "code", digits });
    return true;
  }

  /** The device is stored under `name`; false when nothing waits for a name. */
  named(name: string): boolean {
    const w = this.nameWaiter;
    if (!w) return false;
    this.nameWaiter = null;
    w.resolve(name);
    return true;
  }

  /** Events after `after`, waiting up to `waitMs` for one. */
  async since(after: number, waitMs: number): Promise<Numbered[]> {
    const ready = () => this.events.filter((e) => e.n > after);
    if (ready().length || this.closed || waitMs <= 0) return ready();
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, waitMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
    return ready();
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * Serve `/api/pair…`. The caller has checked the local key and that the request came to a
 * loopback name (not an `--allow-host` one).
 */
export async function handlePair(
  req: Request,
  path: string,
  ctx: {
    pairing: Pairing;
    clock: Clock;
    hubId: string;
    /** The LAN listener's device URL (`ws://host:port/device`), null without `--lan`. */
    lanUrl?: string | null;
    /** The flow of the window open now (one at a time), kept by the server. */
    flow: { current: LoopbackFlow | null };
  },
): Promise<Response> {
  const flow = ctx.flow.current;
  const body = async (): Promise<Record<string, unknown>> => {
    try {
      const b = (await req.json()) as unknown;
      return typeof b === "object" && b !== null ? (b as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  if (path === PAIR_PATH && req.method === "POST") {
    if (ctx.pairing.isOpen) return json({ error: "a pairing window is open already" }, 409);
    const b = await body();
    const f = new LoopbackFlow(ctx.clock, () => ctx.pairing.close("ended"));
    ctx.flow.current = f;
    const r = ctx.pairing.open(f, { keepOpen: b.keepOpen === true });
    if (!r.ok) return json({ error: r.error }, 409);
    return json({ until: r.until, hubId: ctx.hubId });
  }
  if (path === `${PAIR_PATH}/hub` && req.method === "GET")
    return json({ hubId: ctx.hubId, lanUrl: ctx.lanUrl ?? null });
  if (path === PAIR_PATH && req.method === "DELETE") {
    if (flow && !flow.closed) ctx.pairing.close("ended");
    return json({ ok: true });
  }
  if (!flow) return json({ error: "no pairing window is open" }, 409);

  if (path === `${PAIR_PATH}/events` && req.method === "GET") {
    const url = new URL(req.url);
    const after = Number(url.searchParams.get("after") ?? 0) || 0;
    const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get("wait") ?? 0) || 0));
    flow.touch();
    const events = await flow.since(after, wait);
    flow.touch();
    return json({ events, open: !flow.closed });
  }
  if (path === `${PAIR_PATH}/code` && req.method === "POST") {
    const raw = (await body()).code;
    const digits = typeof raw === "string" ? raw.replace(/\s+/g, "") : "";
    if (!/^\d{6}$/.test(digits)) return json({ error: "the code is six digits" }, 400);
    if (!flow.code(digits)) return json({ error: "no shrimp is waiting for a code" }, 409);
    return json({ ok: true });
  }
  if (path === `${PAIR_PATH}/name` && req.method === "POST") {
    const name = (await body()).name;
    if (typeof name !== "string" || !name) return json({ error: "a name is expected" }, 400);
    if (!flow.named(name)) return json({ error: "no paired shrimp waits for a name" }, 409);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}
