import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ConnectionProblem } from "../connections/client.ts";
import type { Connections } from "../connections/proxy.ts";
import type { HomeConnection } from "../connections/store.ts";
import type { Log } from "../hub.ts";
import { bearerToken } from "../tokens.ts";
import {
  homeConnection,
  Entities,
  State,
  type HomeAdapterFactory,
  type HomeTarget,
} from "./plugin.ts";

/**
 * Home Assistant as a Home provider (#396). Our component runs in Home Assistant and calls the
 * hub, never the other way round, so the hub holds no account for that home:
 *
 *   GET  /api/home-assistant          who this code belongs to    → {v, source, name}
 *   POST /api/home-assistant/poll     {session, v}: wait for asks → {heldMs, asks: [...]}
 *   POST /api/home-assistant/answer   {session, id, …}: one ask's answer
 *
 * Every request carries the source's own code; only its SHA-256 is kept, in the connection's
 * settings. The connection is looked up on each request, so removing it revokes the code at once.
 *
 * **Nothing is remembered or queued.** Entities and states are asked for when needed, and Home
 * Assistant checks the owner's selection for each ask. An ask goes out once, within
 * `START_MS` or never: `ttlMs` and `heldMs` let the component refuse one that arrived late.
 *
 * `HA_PROTOCOL` 1 knew lights only (#396). Both ends must speak the same version: another one is
 * refused with 426, never half understood.
 *
 * Guide: docs/agents/home.md. The other end: integrations/home-assistant.
 */
export const HA_PROVIDER = "home-assistant";
export const HA_PATH = "/api/home-assistant";
export const HA_PROTOCOL = 2;

/** An idle poll is answered (empty) after this long, below a usual proxy's time-out. */
const POLL_MS = 25_000;
/**
 * Without a poll for this long, Home Assistant is gone. Short: it polls again at once, and after a
 * reload there (a changed choice of entities) its new session waits for the old one to end.
 */
const GONE_MS = 2_000;
/** An ask must start in Home Assistant within this time. */
const START_MS = 3_000;
/** Asks open at once per source. */
const ASKS_MAX = 16;
/** The largest body: 64 entities with their names and units. */
const BODY_MAX = 64 * 1024;

const digest = (code: string) => createHash("sha256").update(code).digest("hex");

/** A new source and its code. The code is shown to the owner once and kept nowhere. */
export function newHomeAssistant(): { conn: HomeConnection; code: string } {
  const code = `osh_ha_${randomBytes(32).toString("base64url")}`;
  return { conn: homeConnection(HA_PROVIDER, { settings: { codeHash: digest(code) } }), code };
}

const Session = z.string().regex(/^[0-9a-f]{32}$/);
const Poll = z.strictObject({ session: Session, v: z.number().int().optional() });
const envelope = { session: Session, id: z.uuid() };
const Answer = z.union([
  z.strictObject({ ...envelope, entities: Entities }),
  z.strictObject({ ...envelope, state: State }),
  z.strictObject({ ...envelope, accepted: z.literal(true) }),
  z.strictObject({
    ...envelope,
    error: z.enum([
      "not_shared",
      "unavailable",
      "not_dimmable",
      "no_value",
      "late",
      "unsure",
      "failed",
    ]),
  }),
]);
type Answer = z.infer<typeof Answer>;
type AnswerError = Extract<Answer, { error: string }>["error"];

const MAYBE = "(it may still have changed)";
/** Home Assistant's refusals in the hub's words: the component sends a code, never its own text. */
const PROBLEMS: Record<AnswerError, [string, string]> = {
  not_shared: [
    "Home Assistant does not share this (or only for reading)",
    "choose it again under Configure, OpenShrimp, in Home Assistant",
  ],
  unavailable: ["it is unavailable in Home Assistant", "check the device there"],
  not_dimmable: ["this can't be dimmed", "leave brightness out"],
  no_value: ["the sensor has no number to read now", "check the sensor in Home Assistant"],
  late: ["the command reached Home Assistant too late and was not run", "try again later"],
  unsure: [`Home Assistant did not confirm the command in time ${MAYBE}`, "read it again"],
  failed: [`the command failed in Home Assistant ${MAYBE}`, "its log says why"],
};
const gone = (sent: boolean, op: Op["op"]) =>
  new ConnectionProblem(
    sent && op === "set"
      ? `the link to Home Assistant broke ${MAYBE}`
      : "Home Assistant is not connected to the hub",
    "check that it runs, and that its OpenShrimp integration fits this hub's version and reports no error",
  );

type Op =
  | { op: "list" }
  | { op: "read"; entity: string }
  | ({ op: "set"; entity: string } & HomeTarget);

interface Ask {
  id: string;
  what: Op;
  startBy: number;
  sent: boolean;
  resolve(a: Answer): void;
  reject(e: unknown): void;
}

/** One connected Home Assistant. */
interface Link {
  name: string;
  session: string;
  asks: Map<string, Ask>;
  /** Hands the waiting asks to the open poll; null between two polls. */
  deliver: (() => void) | null;
  gone: ReturnType<typeof setTimeout> | null;
}

export interface HomeAssistantOptions {
  log: Log;
  /** Refused requests (throttled by the caller). */
  logRefusal: Log;
  /** Tests: shorter times. */
  times?: Partial<{ poll: number; gone: number; start: number }>;
}

export class HomeAssistantLinks {
  private readonly links = new Map<string, Link>();
  private closed = false;
  private readonly times: { poll: number; gone: number; start: number };

  constructor(private readonly o: HomeAssistantOptions) {
    this.times = { poll: POLL_MS, gone: GONE_MS, start: START_MS, ...o.times };
  }

  readonly adapter: HomeAdapterFactory = ({ source }) => ({
    list: async (signal) => {
      const a = await this.ask(source, { op: "list" }, signal);
      if ("entities" in a) return a.entities;
      throw new Error("Home Assistant answered something else");
    },
    read: async (entity, signal) => {
      const a = await this.ask(source, { op: "read", entity }, signal);
      if ("state" in a) return a.state;
      throw new Error("Home Assistant answered something else");
    },
    set: async (entity, to, signal) => {
      const a = await this.ask(source, { op: "set", entity, ...to }, signal);
      if (!("accepted" in a)) throw new Error("Home Assistant answered something else");
    },
    close: () => this.end(source),
  });

  /** The hub stops. */
  close() {
    this.closed = true;
    for (const source of [...this.links.keys()]) this.end(source);
  }

  /** `connections`: as they are now. `hold`: the request may wait (no idle time-out). */
  async handle(
    req: Request,
    path: string,
    connections: Pick<Connections, "names" | "get" | "tools">,
    hold: () => void,
  ): Promise<Response> {
    if (this.closed) return reply({ error: "the hub stops" }, 503);
    const found = authenticate(req, connections);
    if (!found) {
      this.o.logRefusal("refused api home-assistant: missing or unknown code");
      return reply({ error: "missing or unknown code" }, 401);
    }
    const [name, conn] = found;
    const action = path.slice(HA_PATH.length);
    if (action === "" && req.method === "GET")
      return reply({ v: HA_PROTOCOL, source: conn.source, name });
    if (req.method !== "POST" || (action !== "/poll" && action !== "/answer"))
      return reply({ error: "not found" }, 404);
    const body = await readJson(req);
    if (action === "/poll") {
      const p = Poll.safeParse(body);
      if (!p.success) return reply({ error: "bad request" }, 400);
      if (p.data.v !== HA_PROTOCOL) {
        this.o.logRefusal(
          `refused api home-assistant: the integration of ${name} has another version: update it and the hub`,
        );
        return reply({ error: "another version", v: HA_PROTOCOL }, 426);
      }
      hold();
      // What it shares shows in the lists (the CLI, the phone) once it is there.
      const connected = () => void connections.tools(name).catch(() => {});
      return this.poll(req, name, conn.source, p.data.session, connected);
    }
    const a = Answer.safeParse(body);
    if (!a.success) return reply({ error: "bad request" }, 400);
    const link = this.links.get(conn.source);
    const ask = link?.session === a.data.session ? link.asks.get(a.data.id) : undefined;
    // An answer nobody waits for any more is dropped.
    if (ask?.sent) ask.resolve(a.data);
    return reply({});
  }

  private poll(
    req: Request,
    name: string,
    source: string,
    session: string,
    connected: () => void,
  ): Promise<Response> {
    let link = this.links.get(source);
    // The first one keeps the link while it lives: two that share a code don't take turns.
    if (link && link.session !== session)
      return Promise.resolve(reply({ error: "another Home Assistant uses this code" }, 409));
    const fresh = !link;
    link ??= { name, session, asks: new Map(), deliver: null, gone: null };
    const l = link;
    this.links.set(source, l);
    l.deliver?.(); // an earlier poll of the same session, whose connection got lost: end it
    if (l.gone) clearTimeout(l.gone);
    l.gone = null;
    const began = performance.now();
    return new Promise<Response>((resolve) => {
      const done = () => {
        clearTimeout(idle);
        req.signal.removeEventListener("abort", aborted);
        l.deliver = null;
        const now = performance.now();
        const asks = [...l.asks.values()].filter((a) => !a.sent && a.startBy > now);
        for (const a of asks) a.sent = true;
        if (this.links.get(source) === l)
          l.gone = setTimeout(() => this.end(source), this.times.gone);
        resolve(
          reply({
            heldMs: Math.round(now - began),
            asks: asks.map((a) => ({ id: a.id, ttlMs: Math.round(a.startBy - now), ...a.what })),
          }),
        );
      };
      const aborted = () => {
        if (l.deliver !== done) return;
        clearTimeout(idle);
        l.deliver = null;
        this.end(source);
        resolve(reply({}));
      };
      const idle = setTimeout(done, this.times.poll);
      req.signal.addEventListener("abort", aborted, { once: true });
      l.deliver = done;
      if (req.signal.aborted) return aborted();
      if ([...l.asks.values()].some((a) => !a.sent)) return done();
      if (fresh) {
        this.o.log(`home: ${name}: Home Assistant connected`);
        connected();
      }
    });
  }

  private ask(source: string, what: Op, signal: AbortSignal): Promise<Answer> {
    const link = this.links.get(source);
    if (!link) return Promise.reject(gone(false, what.op));
    if (link.asks.size >= ASKS_MAX)
      return Promise.reject(new ConnectionProblem("too many calls at once", "try again later"));
    signal.throwIfAborted();
    const id = randomUUID();
    return new Promise<Answer>((resolve, reject) => {
      const settle = () => {
        clearTimeout(unsent);
        signal.removeEventListener("abort", aborted);
        link.asks.delete(id);
      };
      const ask: Ask = {
        id,
        what,
        startBy: performance.now() + this.times.start,
        sent: false,
        resolve: (a) => {
          settle();
          if ("error" in a) reject(new ConnectionProblem(...PROBLEMS[a.error]));
          else resolve(a);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
      };
      const aborted = () => ask.reject(signal.reason);
      // No poll came for it: it is never sent.
      const unsent = setTimeout(() => {
        if (!ask.sent) ask.reject(gone(false, what.op));
      }, this.times.start);
      signal.addEventListener("abort", aborted, { once: true });
      link.asks.set(id, ask);
      link.deliver?.();
    });
  }

  private end(source: string) {
    const link = this.links.get(source);
    if (!link) return;
    this.links.delete(source);
    if (link.gone) clearTimeout(link.gone);
    for (const a of [...link.asks.values()]) a.reject(gone(a.sent, a.what.op));
    link.deliver?.();
    this.o.log(`home: ${link.name}: Home Assistant disconnected`);
  }
}

/** The connection whose code the request carries, and its name. */
function authenticate(
  req: Request,
  connections: Pick<Connections, "names" | "get">,
): [string, HomeConnection] | null {
  const code = bearerToken(req.headers);
  if (!code) return null;
  const hash = Buffer.from(digest(code), "hex");
  for (const name of connections.names()) {
    const conn = connections.get(name);
    if (conn?.transport !== "home" || conn.provider !== HA_PROVIDER) continue;
    const kept = conn.settings.codeHash;
    if (typeof kept !== "string" || !/^[0-9a-f]{64}$/.test(kept)) continue;
    if (timingSafeEqual(Buffer.from(kept, "hex"), hash)) return [name, conn];
  }
  return null;
}

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The body as JSON; undefined when it is too large or not JSON. */
async function readJson(req: Request): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of req.body ?? []) {
      size += part.byteLength;
      if (size > BODY_MAX) return undefined;
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    return undefined;
  }
}
