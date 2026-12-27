import { isIP } from "node:net";
import { connect } from "node:tls";
import { z } from "zod";
import { ConnectionProblem } from "../connections/client.ts";
import {
  HOME_ENTITIES_MAX,
  type HomeAdapterFactory,
  type HomeEntity,
  type HomeState,
  type HomeTarget,
} from "./plugin.ts";

/**
 * A Philips Hue bridge as a Home provider (#397): the hub calls the bridge's local V2 API over
 * HTTPS. What the owner shared is in the connection's settings (home/hue-cli.ts), each by its V2
 * id; nothing else on the bridge is reachable through the adapter: no groups, rooms or scenes.
 * Lights and plugs can be set, sensors only read.
 *
 * **Who the bridge is.** Its certificate names it by its id and is not one a public authority
 * signed. The owner looks at it once, during the setup, and its SHA-256 is kept. Every connection
 * after that compares it before the first byte of a request, so the key only goes to that bridge.
 * This is why requests are written on the checked TLS socket here: `node:http` in Bun ignores a
 * socket it is given.
 *
 * One request per connection, no redirects, nothing tried again.
 *
 * Guide: docs/agents/home.md.
 */
export const HUE_PROVIDER = "hue";

/** The largest answer: every resource of a type on a big bridge, with room. */
const BODY_MAX = 2 * 1024 * 1024;
const HEAD_MAX = 16 * 1024;

const KEY = /^[\w-]{16,128}$/;
const HueId = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);

/** What can be shared. A plug is a `light` to the bridge; the others are its resource types. */
const SENSOR_TYPES = ["motion", "contact", "temperature", "light_level"] as const;
type SensorType = (typeof SENSOR_TYPES)[number];
export type HueType = "light" | "plug" | SensorType;
export const HUE_TYPES: ReadonlySet<HueType> = new Set(["light", "plug", ...SENSOR_TYPES]);

const share = {
  export: z.string().regex(/^[0-9a-f]{32}$/),
  /** The resource's V2 id: it stays when the device is renamed. */
  id: HueId,
};
const Shared = z.discriminatedUnion("type", [
  z.strictObject({ ...share, type: z.enum(["light", "plug"]), writable: z.boolean() }),
  z.strictObject({ ...share, type: z.enum(SENSOR_TYPES), writable: z.literal(false) }),
]);
export type HueShare = z.infer<typeof Shared>;
/** A share from when the hub knew lights only (#397): the same light, with the same export. */
const OldShared = z
  .strictObject({ export: share.export, light: HueId, writable: z.boolean() })
  .transform((l) => ({
    export: l.export,
    id: l.light,
    type: "light" as const,
    writable: l.writable,
  }));
const bridgeSettings = {
  /** `host` or `host:port`, as `parseAddress` returns it. */
  address: z.string(),
  bridge: z.string().regex(/^[0-9a-f]{16}$/),
  /** SHA-256 of the bridge's certificate. */
  fingerprint: z.string().regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/),
};
export const HueSettings = z.union([
  z.strictObject({ ...bridgeSettings, entities: z.array(Shared).max(HOME_ENTITIES_MAX) }),
  z
    .strictObject({ ...bridgeSettings, lights: z.array(OldShared).max(HOME_ENTITIES_MAX) })
    .transform(({ lights, ...at }) => ({ ...at, entities: lights as HueShare[] })),
]);
export type HueSettings = z.infer<typeof HueSettings>;

const Ref = z.object({ rid: z.string(), rtype: z.string() });
const Name = z.string().max(400);
const Light = z.object({
  id: HueId,
  type: z.literal("light"),
  owner: Ref,
  metadata: z.object({ name: Name, archetype: z.string().optional() }),
  on: z.object({ on: z.boolean() }),
  dimming: z.object({ brightness: z.number().min(0).max(100) }).optional(),
});
const Device = z.object({ id: HueId, metadata: z.object({ name: Name }) });
/** A bridge says `…_valid: false`, or leaves the report out, while a sensor has no reading. */
const sensor = { id: HueId, owner: Ref, enabled: z.boolean() };
const SENSORS = {
  motion: z
    .object({
      ...sensor,
      type: z.literal("motion"),
      motion: z.object({
        motion: z.boolean().optional(),
        motion_valid: z.boolean().optional(),
        motion_report: z.object({ motion: z.boolean() }).optional(),
      }),
    })
    .transform(({ motion: m, ...r }) => ({
      ...r,
      value: m.motion_valid === false ? undefined : (m.motion_report?.motion ?? m.motion),
    })),
  contact: z
    .object({
      ...sensor,
      type: z.literal("contact"),
      contact_report: z.object({ state: z.enum(["contact", "no_contact"]) }).optional(),
    })
    // True means open, as for a door in Home Assistant.
    .transform(({ contact_report: c, ...r }) => ({
      ...r,
      value: c && c.state === "no_contact",
    })),
  temperature: z
    .object({
      ...sensor,
      type: z.literal("temperature"),
      temperature: z.object({
        temperature: z.number().optional(),
        temperature_valid: z.boolean().optional(),
        temperature_report: z.object({ temperature: z.number() }).optional(),
      }),
    })
    .transform(({ temperature: t, ...r }) => ({
      ...r,
      value:
        t.temperature_valid === false
          ? undefined
          : (t.temperature_report?.temperature ?? t.temperature),
    })),
  light_level: z
    .object({
      ...sensor,
      type: z.literal("light_level"),
      light: z.object({
        light_level: z.number().min(0).max(100_000).optional(),
        light_level_valid: z.boolean().optional(),
        light_level_report: z.object({ light_level: z.number().min(0).max(100_000) }).optional(),
      }),
    })
    .transform(({ light: l, ...r }) => {
      const level =
        l.light_level_valid === false
          ? undefined
          : (l.light_level_report?.light_level ?? l.light_level);
      return { ...r, value: level === undefined ? undefined : lux(level) };
    }),
};
/** The bridge gives 10000 × log10(lux) + 1, and 0 for no light at all. */
const lux = (level: number) => (level ? Math.round(10 ** ((level - 1) / 10_000) * 100) / 100 : 0);

/** The same words for the tools and for a reading. */
const MEASURES = {
  motion: { deviceClass: "motion" },
  contact: { deviceClass: "opening" },
  temperature: { unit: "°C", deviceClass: "temperature" },
  light_level: { unit: "lx", deviceClass: "illuminance" },
};

/** Something on the bridge that can be shared. */
export interface HueResource {
  id: string;
  type: HueType;
  name: string;
  dimmable: boolean;
}

const lightOf = (raw: unknown) => {
  const l = Light.safeParse(raw).data;
  if (!l) return null;
  // The archetype is what the owner sees and picks in the Hue app.
  const type: HueType = l.metadata.archetype?.includes("plug") ? "plug" : "light";
  return { ...l, type, name: l.metadata.name, dimmable: type === "light" && !!l.dimming };
};

const Zigbee = z.object({ owner: Ref, status: z.string() });
const Envelope = z.object({
  errors: z.array(z.unknown()).default([]),
  data: z.array(z.unknown()).default([]),
});
const Config = z.object({ name: z.string().max(400), bridgeid: z.string() });
const Paired = z.tuple([
  z.union([
    z.object({ success: z.object({ username: z.string().regex(KEY) }) }),
    z.object({ error: z.object({ type: z.number() }) }),
  ]),
]);

/** `192.0.2.7`, `bridge.lan:8443`, `[2001:db8::7]` → the same, tidied; null when it is not one. */
export function parseAddress(raw: string): string | null {
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(raw)) return null;
  try {
    return new URL(`https://${raw}`).host || null;
  } catch {
    return null;
  }
}

const unexpected = () =>
  new ConnectionProblem("the Hue bridge gave an unexpected answer", "check that it is up to date");

interface Ask {
  method: "GET" | "PUT" | "POST";
  path: string;
  key?: string;
  body?: unknown;
}
interface Cert {
  fingerprint: string;
  /** The certificate's common name: the bridge's id. */
  name: string;
}

/**
 * One request on a connection of its own. With a `pin`, nothing is sent to a bridge with another
 * certificate; without one, no key may be sent.
 */
function request(
  address: string,
  pin: string | null,
  ask: Ask,
  signal: AbortSignal,
): Promise<{ status: number; json: unknown; cert: Cert }> {
  if (ask.key !== undefined && (pin === null || !KEY.test(ask.key)))
    return Promise.reject(
      new ConnectionProblem("the Hue bridge's key can't be used", "set the bridge up again"),
    );
  const url = new URL(`https://${address}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let sent = false;
    let cert: Cert = { fingerprint: "", name: "" };
    let got = Buffer.alloc(0);
    const socket = connect({
      host,
      port: Number(url.port || 443),
      ...(isIP(host) ? {} : { servername: host }),
      ALPNProtocols: ["http/1.1"],
      // The bridge's certificate has no public authority: it is compared below instead.
      rejectUnauthorized: false,
    });
    const end = (fn: () => void) => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      fn();
    };
    const fail = (e: unknown) => end(() => reject(e));
    const onAbort = () => fail(signal.reason);
    const broke = () =>
      fail(
        sent
          ? new ConnectionProblem(
              `the link to the Hue bridge broke${ask.method === "PUT" ? " (it may still have changed)" : ""}`,
              "try again later",
            )
          : new ConnectionProblem(
              "the Hue bridge can't be reached",
              "check that it is on, and that its address did not change",
            ),
      );
    const take = (ended: boolean) => {
      try {
        const answer = parseAnswer(got, ended);
        if (answer) end(() => resolve({ ...answer, cert }));
        else if (ended) broke();
      } catch {
        fail(unexpected());
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    socket.on("error", broke);
    socket.on("close", () => take(true));
    socket.on("end", () => take(true));
    socket.on("data", (chunk: Buffer) => {
      if (!sent) return;
      got = Buffer.concat([got, chunk]);
      if (got.length > BODY_MAX) fail(unexpected());
      else take(false);
    });
    socket.once("secureConnect", () => {
      const peer = socket.getPeerCertificate();
      cert = { fingerprint: peer?.fingerprint256 ?? "", name: String(peer?.subject?.CN ?? "") };
      if (!cert.fingerprint || (pin !== null && cert.fingerprint !== pin))
        return fail(
          new ConnectionProblem(
            "another certificate than the Hue bridge's answered at its address",
            "check the address; for a new or reset bridge, remove the connection and add it again",
          ),
        );
      const body = ask.body === undefined ? "" : JSON.stringify(ask.body);
      sent = true;
      socket.write(
        [
          `${ask.method} ${ask.path} HTTP/1.1`,
          `Host: ${address}`,
          "Accept: application/json",
          "Connection: close",
          ...(ask.key ? [`hue-application-key: ${ask.key}`] : []),
          ...(body
            ? ["Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`]
            : []),
          "",
          body,
        ].join("\r\n"),
      );
    });
  });
}

/** An HTTP/1.1 answer with a JSON body; null while it is not whole. Throws when it is not one. */
export function parseAnswer(got: Buffer, ended: boolean): { status: number; json: unknown } | null {
  const split = got.indexOf("\r\n\r\n");
  if (split > HEAD_MAX || (split < 0 && got.length > HEAD_MAX)) throw new Error("head too long");
  if (split < 0) return null;
  const [first, ...lines] = got.toString("latin1", 0, split).split("\r\n");
  const status = Number(/^HTTP\/1\.[01] ([2-5]\d\d)(?: |$)/.exec(first!)?.[1]);
  if (!status) throw new Error("not an HTTP answer");
  const header = (name: string) =>
    lines
      .find((l) => l.toLowerCase().startsWith(`${name}:`))
      ?.slice(name.length + 1)
      .trim();
  let body = got.subarray(split + 4);
  const length = header("content-length");
  if (header("transfer-encoding")?.toLowerCase() === "chunked") {
    const parts: Buffer[] = [];
    for (let at = 0; ;) {
      const eol = body.indexOf("\r\n", at);
      if (eol < 0) return null;
      const size = /^([0-9a-f]{1,6})\s*(?:;|$)/i.exec(body.toString("latin1", at, eol))?.[1];
      if (!size) throw new Error("not a chunk");
      const n = parseInt(size, 16);
      const next = eol + 2 + n + 2;
      if (body.length < next) return null;
      if (body[next - 2] !== 13 || body[next - 1] !== 10) throw new Error("bad chunk ending");
      if (n === 0) break;
      parts.push(body.subarray(eol + 2, eol + 2 + n));
      at = next;
    }
    body = Buffer.concat(parts);
  } else if (length !== undefined) {
    if (!/^\d{1,7}$/.test(length)) throw new Error("bad length");
    if (body.length < Number(length)) return null;
    body = body.subarray(0, Number(length));
  } else if (!ended) return null;
  // Only a plain answer is read; an error's body (or a redirect's) may be anything.
  return { status, json: status < 300 ? JSON.parse(body.toString("utf8")) : null };
}

/** Who answers at this address, for the owner to check. Sends no key. */
export async function identify(address: string, signal: AbortSignal) {
  const r = await request(address, null, { method: "GET", path: "/api/0/config" }, signal);
  const config = Config.safeParse(r.json);
  if (r.status !== 200 || !config.success) throw unexpected();
  const bridge = config.data.bridgeid.toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(bridge) || r.cert.name.toLowerCase() !== bridge)
    throw new ConnectionProblem(
      "what answered does not prove to be a Hue bridge: its certificate does not name its id",
      "check the address",
    );
  return { name: config.data.name, bridge, fingerprint: r.cert.fingerprint };
}

/** Ask for a key once: null while the button on the bridge is not pressed. */
export async function pair(
  address: string,
  fingerprint: string,
  signal: AbortSignal,
): Promise<string | null> {
  const body = { devicetype: "openshrimp#hub" };
  const r = await request(address, fingerprint, { method: "POST", path: "/api", body }, signal);
  const answer = Paired.safeParse(r.json);
  if (r.status !== 200 || !answer.success) throw unexpected();
  const [a] = answer.data;
  if ("success" in a) return a.success.username;
  if (a.error.type === 101) return null;
  throw new ConnectionProblem("the Hue bridge refused to pair", "try again later");
}

/** The V2 API of one bridge, with its key. */
export class HueBridge {
  constructor(
    private readonly at: { address: string; fingerprint: string },
    private readonly key: string,
  ) {}

  /** The answer's data; null when the bridge has no such resource (or type). */
  private async clip(
    method: "GET" | "PUT",
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<unknown[] | null> {
    const { address, fingerprint } = this.at;
    const ask = { method, path: `/clip/v2/resource/${path}`, key: this.key, body };
    const { status, json } = await request(address, fingerprint, ask, signal);
    if (status === 401 || status === 403)
      throw new ConnectionProblem(
        "the Hue bridge does not accept the hub's key any more",
        "remove the connection and add it again",
      );
    if (status === 404) return null;
    if (status === 429 || status === 503)
      throw new ConnectionProblem("the Hue bridge is busy", "try again later");
    const answer = Envelope.safeParse(json);
    // 207: the bridge took the command, with a doubt about its effect.
    if ((status === 200 || status === 207) && answer.success && answer.data.errors.length)
      throw new ConnectionProblem(
        method === "PUT"
          ? "the Hue bridge reported a problem with the device (it may still have changed)"
          : "the Hue bridge reported a problem",
        "check that the device has power",
      );
    if (status !== 200 || !answer.success) throw unexpected();
    return answer.data.data;
  }

  /** What can be shared, of these types only. Resources of an unknown shape are left out. */
  async resources(signal: AbortSignal, types: ReadonlySet<HueType>): Promise<HueResource[]> {
    const all = async (type: string) => (await this.clip("GET", type, signal)) ?? [];
    const sensors = SENSOR_TYPES.filter((t) => types.has(t));
    const [lights, devices, ...found] = await Promise.all([
      types.has("light") || types.has("plug") ? all("light") : [],
      // A sensor has no name of its own.
      sensors.length ? all("device") : [],
      ...sensors.map(all),
    ]);
    const names = new Map(
      devices.flatMap((d) => {
        const { data } = Device.safeParse(d);
        return data ? [[data.id, data.metadata.name] as const] : [];
      }),
    );
    return [
      ...lights.flatMap((l) => {
        const light = lightOf(l);
        return light && types.has(light.type) ? [light] : [];
      }),
      ...sensors.flatMap((type, i) =>
        found[i]!.flatMap((raw): HueResource[] => {
          const { data } = SENSORS[type].safeParse(raw);
          if (!data) return [];
          // One device has several sensors: its name, short enough to keep what this one is.
          const device = (names.get(data.owner.rid) ?? "Sensor").slice(0, 36).trim();
          return [{ id: data.id, type, name: `${device} ${typeWords(type)}`, dimmable: false }];
        }),
      ),
    ];
  }

  async read(id: string, type: HueType, signal: AbortSignal): Promise<HomeState> {
    const power = type === "light" || type === "plug";
    const [data, zigbee] = await Promise.all([
      this.clip("GET", `${power ? "light" : type}/${id}`, signal),
      this.clip("GET", "zigbee_connectivity", signal),
    ]);
    if (!data) throw notThere();
    const it = power ? lightOf(data[0]) : SENSORS[type].safeParse(data[0]).data;
    if (data.length !== 1 || !it || it.id !== id) throw unexpected();
    if (it.type !== type) throw notThere();
    // The bridge shows its last known state for a device without power.
    const reachable = zigbee?.some((x) => {
      const z = Zigbee.safeParse(x);
      return z.success && z.data.owner.rid === it.owner.rid && z.data.status === "connected";
    });
    if (!reachable)
      throw new ConnectionProblem(
        "the Hue bridge can't reach the device, so its state is unknown",
        "check that it has power",
      );
    if ("on" in it) {
      const { on, dimming } = it;
      if (!on.on || !dimming || !it.dimmable) return { on: on.on };
      return { on: true, brightness: Math.max(1, Math.round(dimming.brightness)) };
    }
    if (!it.enabled || it.value === undefined)
      throw new ConnectionProblem(
        "the sensor has no reading now",
        "check in the Hue app that it is switched on",
      );
    return { value: it.value, ...MEASURES[it.type] } as HomeState;
  }

  /** A light's or a plug's power (and brightness). */
  async set(id: string, to: HomeTarget, signal: AbortSignal): Promise<void> {
    const data = await this.clip("PUT", `light/${id}`, signal, {
      on: { on: to.on },
      ...(to.brightness === undefined ? {} : { dimming: { brightness: to.brightness } }),
    });
    if (!data) throw notThere();
    if (!data.some((d) => Ref.safeParse(d).data?.rid === id)) throw unexpected();
  }
}

export const typeWords = (type: HueType) => type.replaceAll("_", " ");
const notThere = () =>
  new ConnectionProblem("it is not on the Hue bridge any more", "share another device");

function entityOf(s: HueShare, { name, dimmable }: HueResource): HomeEntity {
  const base = { export: s.export, name };
  switch (s.type) {
    case "light":
      return { ...base, kind: "light", dimmable, writable: s.writable };
    case "plug":
      return { ...base, kind: "switch", writable: s.writable };
    case "motion":
    case "contact":
      return { ...base, kind: "binary_sensor", ...MEASURES[s.type] };
    default:
      return { ...base, kind: "sensor", ...MEASURES[s.type] };
  }
}

export const hueAdapter: HomeAdapterFactory = (ctx) => {
  const settings = HueSettings.safeParse(ctx.settings);
  if (!settings.success)
    throw new ConnectionProblem(
      "its settings are damaged",
      "remove the connection and add it again",
    );
  const { entities } = settings.data;
  let bridge: HueBridge | null = null;
  const open = async () => (bridge ??= new HueBridge(settings.data, await ctx.secret("key")));
  const sharedAs = (exported: string) => {
    const share = entities.find((s) => s.export === exported);
    if (!share) throw new ConnectionProblem("this is not shared any more", "share it again");
    return share;
  };
  return {
    async list(signal) {
      if (!entities.length) return [];
      const types = new Set(entities.map((s) => s.type));
      const there = await (await open()).resources(signal, types);
      const byId = new Map(there.map((x) => [x.id, x]));
      return entities.flatMap((s) => {
        const x = byId.get(s.id);
        // A light that is a plug now (or the other way round) has to be shared again.
        return x?.type === s.type ? [entityOf(s, x)] : [];
      });
    },
    async read(exported, signal) {
      const { id, type } = sharedAs(exported);
      return (await open()).read(id, type, signal);
    },
    async set(exported, to, signal) {
      const { id, writable } = sharedAs(exported);
      // Never true for a sensor.
      if (!writable)
        throw new ConnectionProblem("this is shared for reading only", "share it again");
      await (await open()).set(id, to, signal);
    },
  };
};
