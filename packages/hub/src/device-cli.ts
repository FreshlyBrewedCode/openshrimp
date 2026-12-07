import type { DeviceStore } from "./devices.ts";

/** `openshrimp device …`: pairing by hand (ADR 0009, step 1). */

export const DEVICE_HELP = `  device add <name> <key>        Pair a device by hand: its Ed25519 public key (base64url)
  device list                    List paired devices (name, fingerprint, added, last seen)
  device remove <name>           Unpair a device; a running hub closes its connection
`;
export const DEVICE_USAGE =
  "usage: openshrimp device add <name> <public key> | list | remove <name>";

/** Runs a device command; null when the arguments don't make one (print the usage). */
export function deviceCommand(
  store: DeviceStore,
  action: string | undefined,
  arg: string | undefined,
  rest: string[],
  say: (line: string) => void,
): number | null {
  if (action === "add" && arg && rest.length === 1) {
    const d = store.add(arg, rest[0]!);
    say(`Paired "${d.name}" (key ${d.fingerprint}). It can sign in now, on loopback or --lan.`);
    return 0;
  }
  if (action === "list" && !arg) {
    const all = store.list();
    if (all.length === 0)
      say("No paired devices. Pair one with: openshrimp device add <name> <key>");
    for (const d of all)
      say(
        `${d.name}  ${d.fingerprint}  added ${d.added}  last seen ${d.lastSeen ?? "never"}  key ${d.key}`,
      );
    return 0;
  }
  if (action === "remove" && arg && rest.length === 0) {
    const gone = store.remove(arg);
    if (!gone) throw new Error(`no paired device named "${arg}"`);
    say(`Removed "${gone.name}" (key ${gone.fingerprint}).`);
    return 0;
  }
  return null;
}
