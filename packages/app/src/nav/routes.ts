/**
 * The app's places, as hash routes (`#/connections/mail`): the home stack, the screens pushed
 * on it and the sheets over them. Pure: `parse`, `format`, `parentOf` (where back goes when
 * there is no earlier entry: a link opened cold), `under` (what a sheet sits on).
 */
export type Route =
  | { name: "home" }
  | { name: "shrimps" }
  | { name: "shrimp"; id: string }
  | { name: "forget"; id: string }
  /** A shrimp's Wi-Fi networks and its remote access (#383), and the sheets over them. */
  | { name: "networks"; id: string }
  | { name: "network-add"; id: string }
  /** `pick` stands for a saved network in this run of the app: its name stays out of the history. */
  | { name: "network"; id: string; pick: string }
  | { name: "network-forget"; id: string; pick: string }
  | { name: "remote"; id: string; step: RemoteStep }
  | { name: "pair"; first: boolean }
  | { name: "pair-code"; first: boolean }
  | { name: "paired"; id: string; first: boolean }
  | { name: "sent" }
  | { name: "page"; id: string }
  | { name: "apps" }
  | { name: "connections" }
  | { name: "connection"; id: string }
  | { name: "sign-in"; id: string }
  | { name: "other" }
  | { name: "ask"; id: string }
  /** The update, opened: the question, a run under way, or how the last one ended. */
  | { name: "update" }
  | { name: "settings" }
  | { name: "updates" }
  | { name: "role"; id: "assistant" | "cheap" }
  /** Agent headlines (#213), under the cheap model that writes them. */
  | { name: "headlines" }
  /** Spoken replies, on a hub that has them. */
  | { name: "playback" }
  | { name: "secrets" }
  | { name: "notifications" }
  | { name: "this-phone" }
  | { name: "welcome"; step: 1 | 2 | 3 }
  | { name: "missing"; path: string };

export const REMOTE_STEPS = ["on", "off", "remove"] as const;
export type RemoteStep = (typeof REMOTE_STEPS)[number];

export const HOME: Route = { name: "home" };

export function parse(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const [path = "/", query = ""] = raw.split("?");
  const first = new URLSearchParams(query).has("first");
  const p = path.split("/").filter(Boolean).map(decodeURIComponent);
  const [a, b, c, d, e] = p;
  if (p.length === 0) return HOME;
  if (a === "shrimps") {
    if (!b) return { name: "shrimps" };
    if (c === "forget" && p.length === 3) return { name: "forget", id: b };
    if (c === "networks") {
      if (p.length === 3) return { name: "networks", id: b };
      if (d === "add" && p.length === 4) return { name: "network-add", id: b };
      if (d === "saved" && e && p.length === 5) return { name: "network", id: b, pick: e };
      if (d === "forget" && e && p.length === 5) return { name: "network-forget", id: b, pick: e };
      const step = REMOTE_STEPS.find((x) => x === e);
      if (d === "remote" && step && p.length === 5) return { name: "remote", id: b, step };
    }
    if (p.length === 2) return { name: "shrimp", id: b };
  }
  if (a === "pair") {
    if (!b) return { name: "pair", first };
    if (b === "code" && p.length === 2) return { name: "pair-code", first };
    if (b === "done" && c && p.length === 3) return { name: "paired", id: c, first };
  }
  if (a === "sent" && p.length === 1) return { name: "sent" };
  if (a === "sent" && b && p.length === 2) return { name: "page", id: b };
  if (a === "apps" && p.length === 1) return { name: "apps" };
  if (a === "connections") {
    if (!b) return { name: "connections" };
    if (b === "other" && p.length === 2) return { name: "other" };
    if (c === "sign-in" && p.length === 3) return { name: "sign-in", id: b };
    if (p.length === 2) return { name: "connection", id: b };
  }
  if (a === "asks" && b && p.length === 2) return { name: "ask", id: b };
  if (a === "update" && p.length === 1) return { name: "update" };
  if (a === "settings") {
    if (!b) return { name: "settings" };
    if (b === "spoken-replies" && p.length === 2) return { name: "playback" };
    if (b === "secrets" && p.length === 2) return { name: "secrets" };
    if (b === "notifications" && p.length === 2) return { name: "notifications" };
    if (b === "updates" && p.length === 2) return { name: "updates" };
    if (b === "phone" && p.length === 2) return { name: "this-phone" };
    if ((b === "assistant" || b === "cheap") && p.length === 2) return { name: "role", id: b };
    if (b === "cheap" && c === "headlines" && p.length === 3) return { name: "headlines" };
  }
  if (a === "welcome" && p.length === 2 && (b === "1" || b === "2" || b === "3"))
    return { name: "welcome", step: Number(b) as 1 | 2 | 3 };
  return { name: "missing", path };
}

const enc = encodeURIComponent;

export function format(r: Route): string {
  const q = "first" in r && r.first ? "?first" : "";
  switch (r.name) {
    case "home":
      return "/";
    case "shrimps":
      return "/shrimps";
    case "shrimp":
      return `/shrimps/${enc(r.id)}`;
    case "forget":
      return `/shrimps/${enc(r.id)}/forget`;
    case "networks":
      return `/shrimps/${enc(r.id)}/networks`;
    case "network-add":
      return `/shrimps/${enc(r.id)}/networks/add`;
    case "network":
      return `/shrimps/${enc(r.id)}/networks/saved/${enc(r.pick)}`;
    case "network-forget":
      return `/shrimps/${enc(r.id)}/networks/forget/${enc(r.pick)}`;
    case "remote":
      return `/shrimps/${enc(r.id)}/networks/remote/${r.step}`;
    case "pair":
      return `/pair${q}`;
    case "pair-code":
      return `/pair/code${q}`;
    case "paired":
      return `/pair/done/${enc(r.id)}${q}`;
    case "sent":
      return "/sent";
    case "page":
      return `/sent/${enc(r.id)}`;
    case "apps":
      return "/apps";
    case "connections":
      return "/connections";
    case "connection":
      return `/connections/${enc(r.id)}`;
    case "sign-in":
      return `/connections/${enc(r.id)}/sign-in`;
    case "other":
      return "/connections/other";
    case "ask":
      return `/asks/${enc(r.id)}`;
    case "update":
      return "/update";
    case "settings":
      return "/settings";
    case "updates":
      return "/settings/updates";
    case "role":
      return `/settings/${r.id}`;
    case "headlines":
      return "/settings/cheap/headlines";
    case "playback":
      return "/settings/spoken-replies";
    case "secrets":
      return "/settings/secrets";
    case "notifications":
      return "/settings/notifications";
    case "this-phone":
      return "/settings/phone";
    case "welcome":
      return `/welcome/${r.step}`;
    case "missing":
      return r.path;
  }
}

/** Where back goes when the history has nothing of ours before this entry. */
export function parentOf(r: Route): Route {
  switch (r.name) {
    case "page":
      return { name: "sent" };
    case "shrimp":
      return { name: "shrimps" };
    case "forget":
    case "networks":
      return { name: "shrimp", id: r.id };
    case "network-add":
    case "network":
    case "network-forget":
    case "remote":
      return { name: "networks", id: r.id };
    case "headlines":
      return { name: "role", id: "cheap" };
    case "pair":
      return r.first ? { name: "welcome", step: 3 } : { name: "shrimps" };
    case "pair-code":
      return { name: "pair", first: r.first };
    case "connection":
    case "sign-in":
    case "other":
      return { name: "connections" };
    case "role":
    case "playback":
    case "secrets":
    case "notifications":
    case "updates":
    case "this-phone":
      return { name: "settings" };
    case "welcome":
      return r.step === 1 ? HOME : { name: "welcome", step: (r.step - 1) as 1 | 2 };
    default:
      return HOME;
  }
}

/** The screen a sheet sits on; null for a screen of its own. */
export function under(r: Route): Route | null {
  switch (r.name) {
    case "sign-in":
    case "other":
      return { name: "connections" };
    case "forget":
      return { name: "shrimp", id: r.id };
    case "network-add":
    case "network":
    case "network-forget":
    case "remote":
      return { name: "networks", id: r.id };
    case "this-phone":
      return { name: "settings" };
    default:
      return null;
  }
}
