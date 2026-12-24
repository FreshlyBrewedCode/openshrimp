import {
  NETWORKS_MAX,
  Ssid,
  SSID_MAX_BYTES,
  WIFI_PASSWORD_MAX_BYTES,
  WIFI_PASSWORD_MIN_BYTES,
  type OwnerNetworkAction,
  type OwnerNetworkState,
} from "@openshrimp/protocol";
import type { Live } from "./types.ts";

/**
 * A shrimp's Wi-Fi networks and its way in from elsewhere (Tailscale), as its board answers for
 * them (#383, ADR 0019). The board keeps them and the hub passes them on; the app holds the last
 * answer in memory only. **No answer carries a password**, and a password typed here lives in the
 * open sheet and its one request, nowhere else.
 */
export type Networks = OwnerNetworkState;
export type NetworkAction = OwnerNetworkAction;
/** How many networks a board keeps. Nothing is dropped to make room. */
export const WIFI_MAX = NETWORKS_MAX;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** What is wrong with a network's name, in one line; null when it can be saved. */
export function ssidProblem(ssid: string): string | null {
  if (!ssid) return "Type the network's name.";
  if (bytes(ssid) > SSID_MAX_BYTES)
    return `Too long: a network's name has at most ${SSID_MAX_BYTES} characters, fewer with accents or emoji.`;
  return Ssid.safeParse(ssid).success
    ? null
    : "A network's name can't have one of these characters.";
}

/**
 * The same for a password: 8 to 63 characters the board's radio takes as a passphrase, which are
 * printable ASCII. An open network has none, and is asked for as such.
 */
export function passwordProblem(password: string): string | null {
  if (/[^\x20-\x7e]/.test(password))
    return "A Wi-Fi password has only plain letters, digits, spaces and signs: no accents or emoji.";
  if (password.length < WIFI_PASSWORD_MIN_BYTES)
    return `A Wi-Fi password has at least ${WIFI_PASSWORD_MIN_BYTES} characters.`;
  if (password.length > WIFI_PASSWORD_MAX_BYTES)
    return `Too long: a Wi-Fi password has at most ${WIFI_PASSWORD_MAX_BYTES} characters.`;
  return null;
}

interface Entry {
  value: Networks | null;
  listeners: Set<() => void>;
  busy: Promise<void> | null;
}

/**
 * The last answer per shrimp, in memory, and one request at a time: a board refuses a second one
 * as busy, and answers that overtake each other would show an old list. A list asked for
 * meanwhile is the one under way. A change waits for it; a link that drops ends the wait at once,
 * and `ask` then refuses, so a change never goes out on a later link.
 */
export class NetworkBook {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly ask: (shrimp: string, action: NetworkAction) => Promise<Networks>) {}

  live(shrimp: string): Live<Networks | null> {
    const e = this.entry(shrimp);
    return {
      get: () => e.value,
      subscribe: (fn) => {
        e.listeners.add(fn);
        return () => e.listeners.delete(fn);
      },
    };
  }

  async run(shrimp: string, action: NetworkAction): Promise<void> {
    const e = this.entry(shrimp);
    if (action.kind === "list" && e.busy) return e.busy;
    while (e.busy) await e.busy.catch(() => {});
    const run = this.ask(shrimp, action).then((v) => {
      e.value = v;
      for (const fn of [...e.listeners]) fn();
    });
    e.busy = run;
    try {
      await run;
    } finally {
      e.busy = null;
    }
  }

  private entry(shrimp: string): Entry {
    let e = this.entries.get(shrimp);
    if (!e) this.entries.set(shrimp, (e = { value: null, listeners: new Set(), busy: null }));
    return e;
  }
}
