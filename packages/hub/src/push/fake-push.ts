import { toBase64url } from "@openshrimp/protocol";
import { decryptPayload, newP256Pair, verifyVapid, type P256Pair } from "./webpush.ts";

/**
 * A fake push service for tests (#292): never a real one. It plays both ends a real push
 * service has: the browser that subscribes (its own P-256 key and auth secret, an endpoint on a
 * push service's name with an invented path) and the service that takes the hub's POST, checks
 * the VAPID header against the key the subscription was made with, and opens the message with
 * the browser's key, as the phone would. Nothing leaves the process: it is the hub's `fetch`.
 */
export interface Received {
  endpoint: string;
  message: Record<string, unknown>;
  headers: Record<string, string>;
  /** The encrypted body's length (padding hides the plaintext's). */
  bytes: number;
}

interface Browser {
  ua: P256Pair;
  auth: Uint8Array;
  /** The VAPID public key the subscription was made for (`applicationServerKey`). */
  serverKey: string;
  status: number;
}

export class FakePushService {
  readonly received: Received[] = [];
  /** Every request, even refused ones (with its address). */
  readonly calls: string[] = [];
  private readonly browsers = new Map<string, Browser>();
  private n = 0;
  /** Answer with a redirect, or never, for the next request. */
  next: "redirect" | "hang" | null = null;

  /** `now`: the hub's clock (a test's manual one), for the token's expiry. */
  constructor(private readonly now: () => number = Date.now) {}

  /** A browser subscribes with the hub's VAPID key: what `PushSubscription.toJSON()` gives. */
  subscribe(
    serverKey: string,
    host = "web.push.apple.com",
  ): { endpoint: string; p256dh: string; auth: string } {
    const ua = newP256Pair();
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const endpoint = `https://${host}/fake-${++this.n}-${toBase64url(crypto.getRandomValues(new Uint8Array(12)))}`;
    this.browsers.set(endpoint, { ua, auth, serverKey, status: 201 });
    return { endpoint, p256dh: toBase64url(ua.pub), auth: toBase64url(auth) };
  }

  /** The service's answer for this subscription from now on (410: gone). */
  answer(endpoint: string, status: number) {
    this.browsers.get(endpoint)!.status = status;
  }

  messages(endpoint?: string): Record<string, unknown>[] {
    return this.received.filter((r) => !endpoint || r.endpoint === endpoint).map((r) => r.message);
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    this.calls.push(url);
    if (init?.redirect !== "manual") throw new Error("the hub must not follow redirects");
    const next = this.next;
    this.next = null;
    if (next === "hang")
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    if (next === "redirect")
      return new Response(null, {
        status: 307,
        headers: { Location: "http://127.0.0.1:1/" },
      });
    const b = this.browsers.get(url);
    if (!b) return new Response(null, { status: 404 });
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const v = await verifyVapid(headers.authorization ?? "", url, Math.floor(this.now() / 1000));
    if (!v.ok || v.key !== b.serverKey) return new Response(null, { status: 403 });
    if (headers["content-encoding"] !== "aes128gcm" || !headers.ttl)
      return new Response(null, { status: 400 });
    if (b.status !== 201) return new Response(null, { status: b.status });
    const body = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
    const plain = await decryptPayload(body, b.ua, b.auth);
    this.received.push({
      endpoint: url,
      message: JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>,
      headers,
      bytes: body.length,
    });
    return new Response(null, { status: 201 });
  }) as typeof fetch;
}
