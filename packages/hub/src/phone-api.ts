import { randomBytes } from "node:crypto";
import { encodeJoinCode, JOIN_SECRET_BYTES, joinLink, toBase64url } from "@openshrimp/protocol";
import type { Clock } from "./hub.ts";
import { LoopbackFlow, MAX_WAIT_MS } from "./pair-api.ts";
import type { Pairing, PairingSecret } from "./pairing.ts";

/**
 * Enrolling a phone (ADR 0014, section 2), the hub's side of `openshrimp device invite`: like the CLI's
 * pairing flow (pair-api.ts), on loopback with the hub's **local key** only (only the hub's shell
 * enrols a phone, open question 5), against the **phone's core** (a `Pairing` that takes `join`
 * secrets alone, so a shrimp asking to pair never takes the phone's slot).
 *
 *   POST   /api/phone            {origin?}  open the window: ten minutes, one phone, one use;
 *                                           the hub draws the 128-bit secret
 *                                           → {until, hubId, origin, link, code}
 *   GET    /api/phone/events?after=n&wait=ms    what happened since n (long poll; the heartbeat)
 *   POST   /api/phone/name       {name}     stored under this name (the CLI wrote devices.json)
 *   DELETE /api/phone                       close the window (Ctrl-C)
 *
 * The secret goes back to the CLI in the answer's body (loopback, the local key), inside the link
 * and the code it prints; the hub logs the window, never the secret. It is bound to this one
 * window: a second `openshrimp device invite` while one is open is refused, and the window closes after
 * a pairing, after ten minutes, after three wrong attempts, or when the CLI goes.
 */

export const PHONE_PATH = "/api/phone";
/** How long the enrolment link works. */
export const PHONE_WINDOW_MS = 10 * 60_000;

/** The CLI's flow for a phone: the secret is the one the hub drew, there from the start. */
export class JoinFlow extends LoopbackFlow {
  constructor(
    clock: Clock,
    onIdle: () => void,
    private readonly drawn: Uint8Array,
  ) {
    super(clock, onIdle);
  }

  override secret(): Promise<PairingSecret> {
    return Promise.resolve({ via: "join", secret: this.drawn });
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

/** Serve `/api/phone…`. The caller has checked the local key and a loopback name. */
export async function handlePhone(
  req: Request,
  path: string,
  ctx: {
    pairing: Pairing;
    clock: Clock;
    hubId: Uint8Array;
    /** The address the phone should use when the CLI names none (`--public-url`, one `--allow-host`, loopback). */
    origin: () => string;
    flow: { current: JoinFlow | null };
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
  if (path === PHONE_PATH && req.method === "POST") {
    if (ctx.pairing.isOpen) return json({ error: "a phone's enrolment is open already" }, 409);
    const b = await body();
    let origin = ctx.origin();
    if (typeof b.origin === "string" && b.origin) {
      try {
        const u = new URL(b.origin);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
        origin = u.origin;
      } catch {
        return json({ error: "the address is https://<name>[:port]" }, 400);
      }
    }
    const secret = new Uint8Array(randomBytes(JOIN_SECRET_BYTES));
    const f = new JoinFlow(ctx.clock, () => ctx.pairing.close("ended"), secret);
    ctx.flow.current = f;
    const r = ctx.pairing.open(f, { ms: PHONE_WINDOW_MS });
    if (!r.ok) return json({ error: r.error }, 409);
    return json({
      until: r.until,
      hubId: toBase64url(ctx.hubId),
      origin,
      link: joinLink(origin, secret, ctx.hubId),
      code: encodeJoinCode(secret),
    });
  }
  if (path === PHONE_PATH && req.method === "DELETE") {
    if (flow && !flow.closed) ctx.pairing.close("ended");
    return json({ ok: true });
  }
  if (!flow) return json({ error: "no enrolment is open" }, 409);
  if (path === `${PHONE_PATH}/events` && req.method === "GET") {
    const url = new URL(req.url);
    const after = Number(url.searchParams.get("after") ?? 0) || 0;
    const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get("wait") ?? 0) || 0));
    flow.touch();
    const events = await flow.since(after, wait);
    flow.touch();
    return json({ events, open: !flow.closed });
  }
  if (path === `${PHONE_PATH}/name` && req.method === "POST") {
    const name = (await body()).name;
    if (typeof name !== "string" || !name) return json({ error: "a name is expected" }, 400);
    if (!flow.named(name)) return json({ error: "no enrolled phone waits for a name" }, 409);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}
