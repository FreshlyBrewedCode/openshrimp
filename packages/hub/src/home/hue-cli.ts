import { ConnectionProblem, readSecret } from "../connections/client.ts";
import type { ConnectionCliOptions } from "../connections/cli.ts";
import { oneLine } from "../connections/elicit.ts";
import {
  checkFree,
  ConnectionsError,
  readConnections,
  updateConnections,
  type HomeConnection,
} from "../connections/store.ts";
import { openSecretStore, type SecretStore } from "../secrets/index.ts";
import {
  HUE_PROVIDER,
  HUE_TYPES,
  HueBridge,
  HueSettings,
  identify,
  pair,
  parseAddress,
  typeWords,
  type HueResource,
  type HueShare,
  type HueType,
} from "./hue.ts";
import { HOME_ENTITIES_MAX, HOME_TIMEOUT_MS, homeConnection, mintId } from "./plugin.ts";

/**
 * Setting up a Hue bridge (#397): `connection add <name> --hue <address>`, then what is
 * shared (`entities`, `share`, `unshare`). The bridge's key goes straight to the secret store, under
 * a name of its own per source, and leaves it with the connection. Guide: docs/agents/home.md.
 */
export const HUE_HELP = `  connection add <name> --hue <address[:port]>
                                 Connect a Philips Hue bridge at its local address: check who it
                                 is, press its button. Shares nothing yet
  connection entities <name>     A Hue bridge's lights, plugs and sensors, their ids and which are
                                 shared (also: connection lights)
  connection share <name> <id> [--control]
                                 Let the assistant and approved apps read one of them; --control:
                                 also switch a light or plug, and dim a light. Sensors are only
                                 read. A changed choice needs new approvals
  connection unshare <name> <id> Take that back
`;

const PAIR_WAIT_MS = 60_000;
const PAIR_PAUSE_MS = 1_000;

const store = async (o: ConnectionCliOptions): Promise<SecretStore> =>
  o.secrets ?? (await openSecretStore(o)).store;

/** A call to the bridge within the time-out, its problems as this command's. */
async function reach<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(HOME_TIMEOUT_MS);
  try {
    return await fn(signal);
  } catch (e) {
    if (e instanceof ConnectionProblem) throw new ConnectionsError(e.message);
    if (signal.aborted) throw new ConnectionsError("the Hue bridge did not answer in time");
    throw e;
  }
}

export async function addHue(name: string, o: ConnectionCliOptions): Promise<number> {
  const address = parseAddress(o.hue!);
  if (!address)
    throw new ConnectionsError("--hue needs the bridge's address, e.g. 192.0.2.7 (no https://)");
  checkFree(readConnections(o.configDir), name);
  // Before the pairing: a key that can't be kept should not be made.
  const secrets = await store(o);
  const found = await reach((s) => identify(address, s));
  o.out(`Found "${oneLine(found.name)}" at ${address}`);
  o.out(`  bridge id    ${found.bridge}`);
  o.out(`  certificate  SHA-256 ${found.fingerprint}`);
  o.out("Compare the id with the label on your bridge (it shows the last six characters).");
  o.out("From now on the hub only talks to a bridge with this certificate.");
  const yes = await o.ask?.("Is this your bridge? [y/N] ");
  if (!/^y(es)?$/i.test(yes?.trim() ?? "")) {
    o.err("openshrimp: nothing added");
    return 1;
  }
  o.out("Press the button on the bridge now (waiting for a minute).");
  const until = Date.now() + (o.huePair?.waitMs ?? PAIR_WAIT_MS);
  let key: string | null;
  while (!(key = await reach((s) => pair(address, found.fingerprint, s)))) {
    if (Date.now() >= until)
      throw new ConnectionsError("the button was not pressed in time; nothing added");
    await Bun.sleep(o.huePair?.pauseMs ?? PAIR_PAUSE_MS);
  }
  const { bridge, fingerprint } = found;
  const settings: HueSettings = { address, bridge, fingerprint, entities: [] };
  const conn = homeConnection(HUE_PROVIDER, { settings });
  // The source is in the name: a bridge added again never meets an old key.
  const secret = `home/${name}/${conn.source}`;
  conn.secrets = { key: secret };
  try {
    await secrets.set(secret, key);
    await updateConnections(o.configDir, (f) => {
      checkFree(f, name);
      f.connections[name] = conn;
    });
  } catch (e) {
    await secrets.remove(secret).catch(() => {});
    throw e;
  }
  o.out(`Added "${name}" (Hue bridge). It shares nothing yet. Choose what it may:`);
  o.out(`  openshrimp connection entities ${name}`);
  return 0;
}

function hueOf(conn: unknown, name: string): { conn: HomeConnection; settings: HueSettings } {
  const c = conn as HomeConnection | undefined;
  if (!c) throw new ConnectionsError(`no connection "${name}"`);
  if (c.transport !== "home" || c.provider !== HUE_PROVIDER)
    throw new ConnectionsError(`${name} is not a Hue bridge: what it shares is not chosen here`);
  const settings = HueSettings.safeParse(c.settings);
  if (!settings.success)
    throw new ConnectionsError(`the settings of ${name} are damaged: remove it and add it again`);
  return { conn: c, settings: settings.data };
}

async function resourcesOf(name: string, o: ConnectionCliOptions) {
  const hue = hueOf(readConnections(o.configDir).connections[name], name);
  const secrets = await store(o);
  const found = await reach(async (s) => {
    const key = await readSecret(secrets, hue.conn.secrets.key ?? `home/${name}`);
    return new HueBridge(hue.settings, key).resources(s, HUE_TYPES);
  });
  return { ...hue, found };
}

export async function listHue(name: string, o: ConnectionCliOptions): Promise<number> {
  const { settings, found } = await resourcesOf(name, o);
  const row = (id: string, type: HueType, label: string, shared?: HueShare) =>
    o.out(
      `  ${id}  ${!shared ? "-      " : shared.writable ? "control" : "read   "}  ${typeWords(type).padEnd(11)}  ${label}`,
    );
  o.out(`On the bridge (${found.length}):`);
  for (const x of found) {
    const was = settings.entities.find((s) => s.id === x.id);
    const shared = was?.type === x.type ? was : undefined;
    const note =
      was && !shared
        ? ` (was shared as a ${typeWords(was.type)}: share it again)`
        : x.type === "light" && !x.dimmable
          ? " (on and off only)"
          : "";
    row(x.id, x.type, `${oneLine(x.name)}${note}`, shared);
  }
  for (const s of settings.entities)
    if (!found.some((x) => x.id === s.id)) row(s.id, s.type, "(not on the bridge any more)", s);
  o.out(`Share one: openshrimp connection share ${name} <id> [--control]`);
  return 0;
}

/** `access` null: not shared any more. */
export async function shareHue(
  name: string,
  id: string,
  access: "read" | "control" | null,
  o: ConnectionCliOptions,
): Promise<number> {
  let it: HueResource | undefined;
  let source: string | undefined;
  // Taking one back needs no bridge: it must work when that is off or gone.
  if (access) {
    const now = await resourcesOf(name, o);
    source = now.conn.source;
    it = now.found.find((x) => x.id === id);
    if (!it)
      throw new ConnectionsError(
        `nothing with that id on the bridge can be shared (openshrimp connection entities ${name})`,
      );
  }
  const writable = access === "control";
  let share: HueShare | undefined;
  if (it) {
    const base = { export: mintId(), id };
    if (it.type === "light" || it.type === "plug") share = { ...base, type: it.type, writable };
    else if (writable)
      throw new ConnectionsError("a sensor can only be read: share it without --control");
    else share = { ...base, type: it.type, writable: false };
  }
  const changed = await updateConnections(o.configDir, (f) => {
    const { conn, settings } = hueOf(f.connections[name], name);
    if (source && conn.source !== source)
      throw new ConnectionsError(`${name} was set up again meanwhile; nothing changed`);
    const was = settings.entities.find((s) => s.id === id);
    if (share ? was?.type === share.type && was.writable === writable : !was) return false;
    const rest = settings.entities.filter((s) => s !== was);
    // Another access or type is another share: what was approved for the old one must not reach it.
    if (share) rest.push(share);
    if (rest.length > HOME_ENTITIES_MAX)
      throw new ConnectionsError(
        `at most ${HOME_ENTITIES_MAX} lights, plugs and sensors can be shared`,
      );
    conn.settings = { ...settings, entities: rest };
    return true;
  });
  if (!it) {
    o.out(changed ? "Not shared any more." : "It was not shared.");
    return 0;
  }
  const what = writable ? "for reading and control" : "for reading only";
  o.out(`${oneLine(it.name)}: shared ${what}${changed ? "" : " already"}.`);
  if (changed) o.out(`Its tools: openshrimp connection tools ${name}`);
  return 0;
}

/** After a Hue connection was removed: its key goes too. */
export async function forgetHueKey(conn: HomeConnection, o: ConnectionCliOptions): Promise<number> {
  for (const secret of Object.values(conn.secrets)) {
    try {
      await (await store(o)).remove(secret);
    } catch (e) {
      o.err(`openshrimp: its key is still in the secret store: ${(e as Error).message}`);
      o.err(`Remove it: openshrimp secret remove ${secret}`);
      return 1;
    }
  }
  o.out("The hub's key for the bridge is deleted. The bridge itself still knows it.");
  return 0;
}
