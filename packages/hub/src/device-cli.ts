import { firmwareLine, type Installed } from "./update/updates.ts";
import { isPhone, isSimulator, kindOf, trustOf, type DeviceStore } from "./devices.ts";

/**
 * `openshrimp device …`: pairing by hand (ADR 0009, step 1), the list and removal. `device pair`
 * (the typed code, ADR 0010) is in cli-pair.ts: it needs the running hub.
 */

export const DEVICE_HELP = `  device setup [--serial <port>] [--wifi-ssid <name>] [--wifi-password-file <file>]
               [--hub <address>:<port>] [--keep-wifi] [--no-pair] [--status]
                                 Set up a shrimp on the USB cable: its Wi-Fi (from the networks
                                 it sees; the password is asked hidden) and the hub's address
                                 (the running hub's --lan by default), then pair it. Run it
                                 again to save another network (up to 8)
  device wifi [list] [--serial <port>]
                                 The Wi-Fi networks a shrimp on the USB cable has saved (it
                                 moves to the next when one is gone); never their passwords
  device wifi forget [<name>] [--serial <port>]
                                 Forget one of them (asked from the list without a name)
  device pair [--name <name>] [--keep-open]
                                 Pair a shrimp (or the simulator) by the six digits it shows:
                                 opens the running hub's pairing window for 5 minutes
  device invite [--url https://<name>[:port]] [--name <name>]
                                 Add the OpenShrimp app on a phone or a browser: prints a link,
                                 its QR code and a code to type (once, for 10 minutes). The old
                                 name, openshrimp phone, still works for now
  device update <name> <image.bin> [--manifest <file>] [--allow-downgrade] [--release <version>]
               [--ask] [--no-wait]
                                 Update a paired shrimp's firmware over the air: the image from
                                 espflash save-image, signed with this hub's firmware key (or its
                                 signed manifest); it must prove itself after the restart, or the
                                 shrimp goes back to the firmware it had. --ask: the shrimp asks
                                 "Update?" on its screen first (Update or Later); it waits up
                                 to a day for the answer
  device update --cancel <name>  Withdraw the update under way for a shrimp (offered, asking
                                 "Update?", or sending; not once it restarts into the image)
  device trust-firmware <name>   Ask a paired, connected shrimp to trust this hub's firmware key
                                 (it asks at pairing by itself): for a shrimp paired before the
                                 key existed, or after the hub's key changed. Only a Yes on the
                                 shrimp answers it
  device add <name> <key>        Pair a device by hand: its Ed25519 public key (base64url)
  device list                    List paired devices and phones (name, fingerprint, kind, how,
                                 link, last seen, trust)
  device trust <name> on|off     Whether its Yes counts as "a Yes on a shrimp" (loosening a
                                 tool from asks to runs); on by default for every paired device
  device remove <name>           Unpair a device or a phone; a running hub closes its connection
`;
export const DEVICE_USAGE =
  "usage: openshrimp device setup [--serial <port>] [--hub <address>:<port>] [--no-pair] | wifi [list | forget [<name>]] [--serial <port>] | pair [--name <name>] [--keep-open] | invite [--url https://<name>] [--name <name>] | update <name> <image.bin> [--manifest <file>] [--allow-downgrade] [--release <version>] [--ask] [--no-wait] | update --cancel <name> | trust-firmware <name> | add <name> <public key> | list | trust <name> on|off | remove <name>";

/** Runs a device command; null when the arguments don't make one (print the usage). */
export function deviceCommand(
  store: DeviceStore,
  action: string | undefined,
  arg: string | undefined,
  rest: string[],
  say: (line: string) => void,
  /**
   * What a shrimp runs, as the hub last heard it (`<data dir>/firmware.json`, update/updates.ts):
   * `device list` shows it as "OpenShrimp 0.3.0 · firmware 5c25cc2" (ADR 0015, 5.5).
   */
  firmwareOf: (key: string) => Installed | null = () => null,
): number | null {
  if (action === "add" && arg && rest.length === 1) {
    const d = store.add(arg, rest[0]!);
    say(`Paired "${d.name}" (key ${d.fingerprint}). It can sign in now, on loopback or --lan.`);
    return 0;
  }
  if (action === "list" && !arg) {
    const all = store.list();
    if (all.length === 0)
      say(
        "No paired devices. Pair one with: openshrimp device pair (the app on a phone or a browser: openshrimp device invite)",
      );
    for (const d of all) {
      // Paired by code: the encrypted link only (the old clear-text one is refused for its key).
      // A phone: enrolled by openshrimp device invite, the owner role on the encrypted link only.
      const how = isPhone(d)
        ? `enrolled ${d.pairedAt ?? d.added}  owner role, encrypted link only`
        : d.via
          ? `paired by ${d.via} ${d.pairedAt ?? d.added}  encrypted link only`
          : `added by hand ${d.added}  old link allowed`;
      const trust = trustOf(d) ? "trusted" : "not trusted";
      const fw = kindOf(d) === "shrimp" ? firmwareOf(d.key) : null;
      say(
        `${d.name}  ${d.fingerprint}  ${kindOf(d)}  ${how}  last seen ${d.lastSeen ?? "never"}  ${trust}${fw ? `  ${firmwareLine(fw)}` : ""}  key ${d.key}`,
      );
    }
    // A simulator whose browser storage was cleared paired again under a new key; its old entry
    // stays until it is removed.
    const sims = all.filter(isSimulator);
    if (sims.length > 1)
      say(
        `${sims.length} simulators: a browser that lost its storage pairs again with a new key. Remove the ones not seen lately: openshrimp device remove <name>`,
      );
    return 0;
  }
  if (action === "trust" && arg && rest.length === 1 && (rest[0] === "on" || rest[0] === "off")) {
    const d = store.trust(arg, rest[0] === "on");
    if (!d) throw new Error(`no paired device named "${arg}"`);
    say(
      d.trusted
        ? `"${d.name}" is trusted: its Yes counts as a Yes on a shrimp (loosening a tool from asks to runs).`
        : `"${d.name}" is not trusted: its Yes does not loosen a tool from asks to runs (one outside action's Yes still counts).`,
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
