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
  HueBridge,
  HueSettings,
  identify,
  pair,
  parseAddress,
  type HueLight,
} from "./hue.ts";
import { HOME_LIGHTS_MAX, HOME_TIMEOUT_MS, homeConnection, mintId } from "./plugin.ts";

/**
 * Setting up a Hue bridge (#397): `connection add <name> --hue <address>`, then which lights are
 * shared (`lights`, `share`, `unshare`). The bridge's key goes straight to the secret store, under
 * a name of its own per source, and leaves it with the connection. Guide: docs/agents/home.md.
 */
export const HUE_HELP = `  connection add <name> --hue <address[:port]>
                                 Connect a Philips Hue bridge at its local address: check who it
                                 is, press its button. Shares no light yet
  connection lights <name>       A Hue bridge's lights, their ids and which are shared
  connection share <name> <light id> [--control]
                                 Let the assistant and approved apps read one light; --control:
                                 also switch and dim it. A changed choice needs new approvals
  connection unshare <name> <light id>
                                 Take that back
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
  const settings: HueSettings = { address, bridge, fingerprint, lights: [] };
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
  o.out(`Added "${name}" (Hue bridge). It shares no light yet. Choose them:`);
  o.out(`  openshrimp connection lights ${name}`);
  return 0;
}

function hueOf(conn: unknown, name: string): { conn: HomeConnection; settings: HueSettings } {
  const c = conn as HomeConnection | undefined;
  if (!c) throw new ConnectionsError(`no connection "${name}"`);
  if (c.transport !== "home" || c.provider !== HUE_PROVIDER)
    throw new ConnectionsError(`${name} is not a Hue bridge: its lights are not chosen here`);
  const settings = HueSettings.safeParse(c.settings);
  if (!settings.success)
    throw new ConnectionsError(`the settings of ${name} are damaged: remove it and add it again`);
  return { conn: c, settings: settings.data };
}

async function lightsOf(name: string, o: ConnectionCliOptions) {
  const hue = hueOf(readConnections(o.configDir).connections[name], name);
  const secrets = await store(o);
  const lights = await reach(async (s) => {
    const key = await readSecret(secrets, hue.conn.secrets.key ?? `home/${name}`);
    return new HueBridge(hue.settings, key).lights(s);
  });
  return { ...hue, lights };
}

export async function listHue(name: string, o: ConnectionCliOptions): Promise<number> {
  const { settings, lights } = await lightsOf(name, o);
  const row = (id: string, label: string) => {
    const shared = settings.lights.find((l) => l.light === id);
    o.out(`  ${id}  ${!shared ? "-      " : shared.writable ? "control" : "read   "}  ${label}`);
  };
  o.out(`${lights.length} light${lights.length === 1 ? "" : "s"} on the bridge:`);
  for (const l of lights)
    row(l.id, `${oneLine(l.metadata.name)}${l.dimming ? "" : " (on and off only)"}`);
  for (const s of settings.lights)
    if (!lights.some((l) => l.id === s.light)) row(s.light, "(not on the bridge any more)");
  o.out(`Share one: openshrimp connection share ${name} <light id> [--control]`);
  return 0;
}

/** `access` null: not shared any more. */
export async function shareHue(
  name: string,
  id: string,
  access: "read" | "control" | null,
  o: ConnectionCliOptions,
): Promise<number> {
  let light: HueLight | undefined;
  let source: string | undefined;
  // Taking a light back needs no bridge: it must work when that is off or gone.
  if (access) {
    const now = await lightsOf(name, o);
    source = now.conn.source;
    light = now.lights.find((l) => l.id === id);
    if (!light)
      throw new ConnectionsError(
        `no light with that id on the bridge (openshrimp connection lights ${name})`,
      );
  }
  const writable = access === "control";
  const changed = await updateConnections(o.configDir, (f) => {
    const { conn, settings } = hueOf(f.connections[name], name);
    if (source && conn.source !== source)
      throw new ConnectionsError(`${name} was set up again meanwhile; nothing changed`);
    const was = settings.lights.find((l) => l.light === id);
    if (access ? was?.writable === writable : !was) return false;
    const rest = settings.lights.filter((l) => l !== was);
    // Another access is another share: what was approved for the old one must not reach it.
    if (access) rest.push({ export: mintId(), light: id, writable });
    if (rest.length > HOME_LIGHTS_MAX)
      throw new ConnectionsError(`at most ${HOME_LIGHTS_MAX} lights can be shared`);
    conn.settings = { ...settings, lights: rest };
    return true;
  });
  if (!access) {
    o.out(changed ? "Not shared any more." : "It was not shared.");
    return 0;
  }
  const what = writable ? "for reading and control" : "for reading only";
  o.out(`${oneLine(light!.metadata.name)}: shared ${what}${changed ? "" : " already"}.`);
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
