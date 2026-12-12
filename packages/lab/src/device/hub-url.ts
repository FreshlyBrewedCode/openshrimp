import type { DeviceState } from "./state.ts";

/** Where the hub listens unless told otherwise (the lab's dev server is on 7971). */
export const DEFAULT_HUB = "ws://127.0.0.1:7970/device";

export interface Where {
  /** `location.search`, e.g. `?hub=ws://127.0.0.1:7975/device`. */
  search: string;
  /** `location.protocol` and `location.host`. */
  protocol: string;
  host: string;
  /** The page came from a running hub (it answers `/health` as one). */
  servedByHub: boolean;
}

/**
 * The device endpoint to connect to: `?hub=` if given (a `ws://`, `wss://`, `http://` or
 * `https://` URL; a bare `host:port` means `ws://host:port/device`), else the page's own origin
 * when a hub served it (so it works behind a reverse proxy too: https page → wss), else the
 * default local hub.
 */
export function hubUrl(w: Where): string {
  const given = new URLSearchParams(w.search).get("hub")?.trim();
  if (given) return normalise(given);
  if (w.servedByHub) return `${w.protocol === "https:" ? "wss" : "ws"}://${w.host}/device`;
  return DEFAULT_HUB;
}

function normalise(given: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `ws://${given}`;
  const u = new URL(withScheme);
  if (u.protocol === "http:") u.protocol = "ws:";
  if (u.protocol === "https:") u.protocol = "wss:";
  if (u.pathname === "/" || u.pathname === "") u.pathname = "/device";
  return u.toString();
}

/** Does `/health`'s answer come from an OpenShrimp hub? */
export function isHubHealth(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { service?: unknown }).service === "openshrimp-hub"
  );
}

/** One line about the link, for the status line under the simulator. */
export function describeLink(s: DeviceState, url: string): { ok: boolean; text: string } {
  const widgets = Object.keys(s.widgets).length;
  if (s.link !== "connected" && s.pairing) {
    switch (s.pairing.step) {
      case "looking":
        return {
          ok: false,
          text: "Not paired: run openshrimp device pair on the hub's machine, then type the six digits shown",
        };
      case "code":
      case "checking":
        return { ok: false, text: `Pairing with ${s.pairing.hub} …` };
      case "paired":
        return { ok: true, text: `Paired with ${s.pairing.hub} as ${s.pairing.name}` };
      case "failed":
        return { ok: false, text: "Wrong code: a new code follows" };
      case "stopped":
        return { ok: false, text: "Pairing paused after three wrong codes: press or tap to retry" };
      case "cant-verify":
        return {
          ok: false,
          text: `Can't verify the hub at ${url}: its key is not the one this browser paired with. Forget hub to pair again`,
        };
    }
  }
  switch (s.link) {
    case "connected":
      return {
        ok: true,
        text: `Connected to the hub${s.hub ? ` ${s.hub}` : ""} · ${s.encrypted ? "encrypted" : "not encrypted"} · ${widgets} widget${widgets === 1 ? "" : "s"}`,
      };
    case "connecting":
      return { ok: false, text: `Connecting to ${url} …` };
    case "reconnecting":
      return { ok: false, text: "Lost the hub, reconnecting …" };
    case "unreachable":
      return { ok: false, text: `Hub not running at ${url}. Start it with: openshrimp serve` };
    case "refused":
      return { ok: false, text: `The hub refused this device: ${s.error?.message ?? "no reason"}` };
  }
}
