import { createHash, randomBytes } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpGrant } from "@openshrimp/schema";
import { z } from "zod";
import type { Log } from "../hub.ts";
import { ConnectionProblem, readSecret } from "../connections/client.ts";
import type { HomeConnection } from "../connections/store.ts";
import type { ToolInfo } from "../connections/tools.ts";
import { flat } from "../question.ts";
import { redactSecrets, type SecretStore } from "../secrets/index.ts";

/**
 * The Home plugin (ADR 0008): lights the owner exported, as tools of a connection. One source (a
 * Hue bridge, a Home Assistant) is one connection of transport `home`, so the assistant and saved
 * apps reach a light the way they reach any other connection: same grants, approvals and audit.
 * It has no automation rules.
 *
 * Each light has a read tool and, when the owner exported it for writing, a set tool. Both take
 * absolute values for that one light: no groups, no wildcards, no provider's own commands.
 *
 * Authority is never kept: every call asks the adapter for the exported lights again.
 * Guide: docs/agents/home.md.
 */

/** One light the owner exported. */
export interface HomeLight {
  /**
   * The export's opaque id (`mintId`), made when the owner exports the light. Never the
   * provider's id, and never used again: a light exported again, or another light, gets a new
   * one. Grants are bound to it.
   */
  export: string;
  /** The name people know it by (shown, never trusted). */
  name: string;
  dimmable: boolean;
  /** The owner lets the hub set it, not only read it. */
  writable: boolean;
}

/** `brightness` is a whole number, 1 to 100. Off is `on: false`, never brightness 0. */
export interface LightState {
  on: boolean;
  brightness?: number;
}

/** One source of lights. Throw a `ConnectionProblem` for what the owner can fix. */
export interface HomeAdapter {
  /**
   * The lights exported now. Called before every read and set, so it must be cheap and current:
   * a light no longer exported is not in it, and a source that can't be reached throws.
   */
  list(signal: AbortSignal): Promise<readonly HomeLight[]>;
  /** The light's state from the source now, not a remembered one. */
  read(light: string, signal: AbortSignal): Promise<LightState>;
  /**
   * Set exactly this. Resolves once the source accepted it. Without `brightness`, only the power
   * changes. Never tries again by itself after `signal` aborts.
   */
  set(light: string, to: LightState, signal: AbortSignal): Promise<void>;
  /** The connection changed or went away, or the hub stops. */
  close?(): void | Promise<void>;
}

export interface HomeAdapterContext {
  /** The connection's name, and its source id (new each time it is added). */
  connection: string;
  source: string;
  /** What the provider keeps in `home.json`: the adapter checks its shape. Never a secret. */
  settings: Readonly<Record<string, unknown>>;
  /** A secret by its key in the connection's `secrets`; a missing one is a `ConnectionProblem`. */
  secret(key: string): Promise<string>;
  log: Log;
}

/** Makes one connection's adapter, on its first use. */
export type HomeAdapterFactory = (ctx: HomeAdapterContext) => HomeAdapter;
/** The adapters the hub has, by the connection's `provider`. */
export type HomeProviders = Readonly<Record<string, HomeAdapterFactory>>;

/** Everything one call does with the source (the list included) ends after this long. */
export const HOME_TIMEOUT_MS = 10_000;
export const HOME_LIGHTS_MAX = 64;
const NAME_MAX = 40;

/** A new opaque id, for a source or an export. */
export const mintId = () => randomBytes(16).toString("hex");

/** A new Home connection, to be written with `updateConnections`. */
export function homeConnection(
  provider: string,
  o: {
    settings?: HomeConnection["settings"];
    secrets?: HomeConnection["secrets"];
    now?: number;
  } = {},
): HomeConnection {
  return {
    transport: "home",
    provider,
    source: mintId(),
    settings: o.settings ?? {},
    secrets: o.secrets ?? {},
    auth: "none",
    tools: {},
    added: new Date(o.now ?? Date.now()).toISOString(),
  };
}

const HOME_TOOL = /^light_[0-9a-f]{20}_(read|set)$/;

/**
 * Whether an app's grant is for a light. By the tool's name alone, so it holds when the
 * connection is gone or can't be reached.
 */
export function isHomeGrant(grant: string): boolean {
  const g = mcpGrant(grant);
  return g !== null && HOME_TOOL.test(g.tool);
}

export const Lights = z
  .array(
    z.strictObject({
      export: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
      name: z.string().max(400),
      dimmable: z.boolean(),
      writable: z.boolean(),
    }),
  )
  .max(HOME_LIGHTS_MAX)
  .refine((l) => new Set(l.map((x) => x.export)).size === l.length, "an export id twice");
const Brightness = z.number().int().min(1).max(100);
export const State = z.strictObject({ on: z.boolean(), brightness: Brightness.optional() });

const BRIGHTNESS_SCHEMA = { type: "integer", minimum: 1, maximum: 100 };

/** What is wrong with a call's arguments, or null. Checked before anyone is asked, and again after. */
export function checkHomeArgs(tool: ToolInfo, args: Record<string, unknown>): string | null {
  if (tool.readOnly)
    return Object.keys(args).length ? "reading a light takes no arguments ({})" : null;
  const r = State.safeParse(args);
  if (!r.success)
    return 'setting a light takes only {"on": true or false, "brightness": a whole number from 1 to 100 (optional)}';
  if (r.data.brightness === undefined) return null;
  if (!r.data.on) return "brightness goes with on: true only";
  const props = tool.inputSchema.properties as Record<string, unknown>;
  return props.brightness ? null : "this light can't be dimmed: leave brightness out";
}

interface LightTool {
  light: HomeLight;
  tool: ToolInfo;
}

function toolsOf(source: string, lights: readonly HomeLight[]): LightTool[] {
  const named = lights.map((light) => ({
    light,
    id: createHash("sha256").update(`${source}\0${light.export}`).digest("hex").slice(0, 20),
    name: flat(light.name).slice(0, NAME_MAX).trim() || "Light",
  }));
  return named.flatMap(({ light, id, name: plain }) => {
    // Two lights of one name: told apart, also in the question a person answers.
    const same = named.filter((x) => x.name.toLowerCase() === plain.toLowerCase()).length > 1;
    const name = same ? `${plain} #${id.slice(0, 4)}` : plain;
    const read: ToolInfo = {
      name: `light_${id}_read`,
      title: `Read ${name}`,
      description: `${name}: read whether this light is on${light.dimmable ? " and its brightness" : ""}.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      light: name,
    };
    const set: ToolInfo = {
      name: `light_${id}_set`,
      title: `Set ${name}`,
      description: `${name}: turn this light on or off${light.dimmable ? ", or on at a brightness" : ""}.`,
      inputSchema: {
        type: "object",
        properties: {
          on: { type: "boolean" },
          ...(light.dimmable ? { brightness: BRIGHTNESS_SCHEMA } : {}),
        },
        required: ["on"],
        additionalProperties: false,
      },
      readOnly: false,
      light: name,
    };
    return [{ light, tool: read }, ...(light.writable ? [{ light, tool: set }] : [])];
  });
}

export interface HomeUpstreamOptions {
  providers: HomeProviders;
  secrets: SecretStore | null;
  log: Log;
  timeoutMs?: number;
}

/** One Home connection, in the place of an MCP client (connections/client.ts `Upstream`). */
export class HomeUpstream {
  private adapter: HomeAdapter | null = null;
  private readonly closed = new AbortController();

  constructor(
    readonly name: string,
    readonly conn: HomeConnection,
    private readonly o: HomeUpstreamOptions,
  ) {}

  listTools(): Promise<ToolInfo[]> {
    return this.run(undefined, async (a, s) => (await this.tools(a, s)).map((t) => t.tool));
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    return this.run(
      signal,
      async (a, s) => {
        const found = (await this.tools(a, s)).find((t) => t.tool.name === name);
        if (!found)
          throw new ConnectionProblem(
            "this light is not shared with the hub any more (or only for reading)",
            `share it again where ${this.name} is set up`,
          );
        const bad = checkHomeArgs(found.tool, args);
        if (bad) return { content: [{ type: "text", text: bad }], isError: true };
        s.throwIfAborted();
        let out: Record<string, unknown>;
        if (found.tool.readOnly) out = { ...State.parse(await a.read(found.light.export, s)) };
        else {
          await a.set(found.light.export, State.parse(args), s);
          out = { accepted: true };
        }
        return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out };
      },
      name.endsWith("_set"),
    );
  }

  async close(): Promise<void> {
    this.closed.abort();
    const a = this.adapter;
    this.adapter = null;
    try {
      await a?.close?.();
    } catch (e) {
      this.log(e);
    }
  }

  private async tools(a: HomeAdapter, signal: AbortSignal): Promise<LightTool[]> {
    return toolsOf(this.conn.source, Lights.parse(await a.list(signal)));
  }

  private open(): HomeAdapter {
    if (this.adapter) return this.adapter;
    const { provider, source, settings, secrets } = this.conn;
    const make = Object.hasOwn(this.o.providers, provider) ? this.o.providers[provider] : undefined;
    if (!make)
      throw new ConnectionProblem(
        `this hub has no Home provider "${provider}"`,
        "update the hub, or remove the connection",
      );
    return (this.adapter = make({
      connection: this.name,
      source,
      settings,
      secret: async (key) => {
        if (!Object.hasOwn(secrets, key))
          throw new ConnectionProblem(
            `its secret "${key}" is not set up`,
            `set ${this.name} up again`,
          );
        return readSecret(this.o.secrets, secrets[key]!);
      },
      log: this.o.log,
    }));
  }

  /**
   * Use the adapter, within the time-out. Every failure becomes a `ConnectionProblem`, which is
   * never tried again: a late "on" is worse than none. The adapter's own words go to the log only.
   */
  private async run<T>(
    signal: AbortSignal | undefined,
    fn: (a: HomeAdapter, signal: AbortSignal) => Promise<T>,
    changes = false,
  ): Promise<T> {
    const s = AbortSignal.any([
      ...(signal ? [signal] : []),
      this.closed.signal,
      AbortSignal.timeout(this.o.timeoutMs ?? HOME_TIMEOUT_MS),
    ]);
    try {
      s.throwIfAborted();
      return await Promise.race([
        fn(this.open(), s),
        new Promise<never>((_, reject) =>
          s.addEventListener("abort", () => reject(s.reason), { once: true }),
        ),
      ]);
    } catch (e) {
      if (e instanceof ConnectionProblem) throw e;
      if (s.aborted)
        throw new ConnectionProblem(
          this.closed.signal.aborted
            ? "the connection was changed or removed meanwhile"
            : `it did not answer in time${changes ? " (the light may still have changed)" : ""}`,
          "try again later",
        );
      this.log(e);
      throw new ConnectionProblem("its source failed", "the hub's log says why; try again later");
    }
  }

  private log(e: unknown) {
    const why = redactSecrets(String((e as Error)?.message ?? e));
    this.o.log(`home: ${this.name}: ${flat(why).slice(0, 300)}`);
  }
}
