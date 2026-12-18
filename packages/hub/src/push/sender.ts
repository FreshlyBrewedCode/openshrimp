import { encryptPayload, vapidAuthorization, type P256Pair } from "./webpush.ts";

/**
 * Sending one push (#292): where it may go, and how. A subscription's endpoint is an address a
 * phone gave the hub, which the hub then POSTs to: it is checked like any address from outside.
 *
 * - **Only the browsers' push services** (`PUSH_SERVICES`): Apple's, Google's, Mozilla's and
 *   Microsoft's, by their names. Standard Web Push in a browser always uses its maker's service,
 *   so nothing else is ever a real subscription; the list is what keeps the hub from POSTing to
 *   a machine on the owner's network (a router, the tailnet, this machine) or anywhere else a
 *   phone (or whoever holds its key) names. Those names are the push services' own, so a name
 *   that resolves somewhere private is not something a phone can arrange.
 * - **`https:` on port 443**, no user name or password in it, no IP address, no fragment, at
 *   most `MAX_ENDPOINT` characters.
 * - **No redirects** (a 3xx is a failure, never followed), **a time limit** on the whole request
 *   (`SEND_TIMEOUT_MS`), the response's body is never read.
 */

/** The push services' names: an endpoint's host is one of them or under one. */
export const PUSH_SERVICES = [
  "push.apple.com", // Safari, every browser on iOS (web.push.apple.com)
  "fcm.googleapis.com", // Chrome, Edge on Android, most Chromium browsers
  "android.googleapis.com", // older Chrome subscriptions
  "push.services.mozilla.com", // Firefox (updates.push.services.mozilla.com)
  "notify.windows.com", // Edge on Windows (*.notify.windows.com)
] as const;

/** Real endpoints are 100 to 300 characters long. */
export const MAX_ENDPOINT = 1024;
/** The whole request, connection included. */
export const SEND_TIMEOUT_MS = 10_000;
/**
 * How long the push service keeps a message for a phone that is off (RFC 8030 `TTL`): an hour.
 * A question older than that is better read in the app than announced.
 */
export const PUSH_TTL_S = 3600;

export type EndpointCheck = { ok: true; url: URL } | { ok: false; why: string };

export function checkEndpoint(text: string): EndpointCheck {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_ENDPOINT)
    return {
      ok: false,
      why: `not an address of at most ${MAX_ENDPOINT} characters`,
    };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, why: "not an address" };
  }
  if (u.protocol !== "https:") return { ok: false, why: "not https" };
  if (u.username || u.password) return { ok: false, why: "a user name or password in it" };
  if (u.port !== "") return { ok: false, why: "a port other than 443" };
  if (u.hash) return { ok: false, why: "a fragment in it" };
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || /^0x/i.test(host))
    return { ok: false, why: "an IP address, not a push service's name" };
  if (!PUSH_SERVICES.some((s) => host === s || host.endsWith(`.${s}`)))
    return { ok: false, why: `${host} is not a known push service` };
  return { ok: true, url: u };
}

export interface PushTarget {
  endpoint: string;
  p256dh: Uint8Array;
  auth: Uint8Array;
}

export type SendResult =
  | { kind: "sent"; status: number }
  /** 404 or 410: the subscription is no more (the app was removed, the permission taken back). */
  | { kind: "gone"; status: number }
  | { kind: "failed"; why: string; status?: number };

export interface SendOptions {
  vapid: P256Pair;
  /** The VAPID contact (`sub`). */
  sub: string;
  nowS: number;
  /** RFC 8030 `Topic`: an undelivered message of the same topic is replaced by this one. */
  topic?: string;
  urgency?: "very-low" | "low" | "normal" | "high";
  ttlS?: number;
  /** Plaintext is padded to this many bytes, so its length tells the push service nothing. */
  padTo?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
  current?: () => boolean;
}

/** Encrypts `message` for the subscription and POSTs it to its push service. Never throws. */
export async function sendPush(
  t: PushTarget,
  message: unknown,
  o: SendOptions,
): Promise<SendResult> {
  const check = checkEndpoint(t.endpoint);
  if (!check.ok) return { kind: "failed", why: check.why };
  let body: Uint8Array;
  let authorization: string;
  try {
    body = await encryptPayload({
      uaPublic: t.p256dh,
      authSecret: t.auth,
      plaintext: new TextEncoder().encode(JSON.stringify(message)),
      ...(o.padTo ? { padTo: o.padTo } : {}),
    });
    authorization = await vapidAuthorization({
      endpoint: t.endpoint,
      key: o.vapid,
      sub: o.sub,
      nowS: o.nowS,
    });
  } catch (e) {
    return { kind: "failed", why: (e as Error).message };
  }
  const f = o.fetch ?? fetch;
  try {
    if (o.current && !o.current()) return { kind: "failed", why: "subscription changed" };
    const res = await f(check.url.href, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(o.timeoutMs ?? SEND_TIMEOUT_MS),
      headers: {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(o.ttlS ?? PUSH_TTL_S),
        Urgency: o.urgency ?? "high",
        ...(o.topic ? { Topic: o.topic } : {}),
        Authorization: authorization,
      },
      body: body as Uint8Array<ArrayBuffer>,
    });
    // The body is never read (it could be anything, of any size).
    void res.body?.cancel().catch(() => {});
    if (res.status >= 200 && res.status < 300) return { kind: "sent", status: res.status };
    if (res.status === 404 || res.status === 410) return { kind: "gone", status: res.status };
    if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect")
      return {
        kind: "failed",
        why: "the push service redirected (not followed)",
        status: res.status,
      };
    return {
      kind: "failed",
      why: `the push service answered ${res.status}`,
      status: res.status,
    };
  } catch (e) {
    const name = (e as Error).name;
    return {
      kind: "failed",
      why:
        name === "TimeoutError" || name === "AbortError"
          ? `no answer within ${(o.timeoutMs ?? SEND_TIMEOUT_MS) / 1000} s`
          : `could not reach the push service (${(e as Error).message})`,
    };
  }
}
