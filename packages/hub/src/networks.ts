import { randomBytes } from "node:crypto";
import type { NetworkAction, NetworksResult, NetworkState } from "@openshrimp/protocol";
import type { Clock } from "./hub.ts";

/**
 * Managing a shrimp's networks (#383, packages/protocol `networks.ts`): one request at a time per
 * link, answered on that link or not at all. A request carries a Wi-Fi password, so nothing here
 * keeps one once it is sent: no queue, no retry, no replay on the next link, no log line.
 */

/** A shrimp writes its flash and answers well within this; the phone's own limit is 20 s. */
export const NETWORKS_TIMEOUT_MS = 10_000;
/** Requests to one shrimp, whichever phone or link asks: this many at once, then so many a second. */
export const NETWORKS_BURST = 20;
export const NETWORKS_RATE = 2;

export type NetworksReply =
  | { ok: true; state: NetworkState }
  | {
      ok: false;
      /**
       * `offline`: no link that can (away, older firmware, not encrypted), nothing was sent;
       * `in-use`: another request is under way; `rate`: too many; `dropped`, `timeout` and
       * `unreadable`: sent, and what the shrimp did is unknown; `refused`: its own `error`.
       */
      why: "offline" | "in-use" | "rate" | "dropped" | "timeout" | "unreadable" | "refused";
      /** With `refused`: the shrimp's code. */
      error?: string;
    };

/** What one link that negotiated `networks` holds. */
export class LinkNetworks {
  private pending: { id: string; done: (r: NetworksReply) => void } | null = null;

  /** `pairedAt`: the pairing this link signed in under; a new pairing of the key ends it. */
  constructor(readonly pairedAt: string | undefined) {}

  get busy(): boolean {
    return this.pending !== null;
  }

  ask(
    action: NetworkAction,
    clock: Clock,
    send: (m: { t: "networks"; id: string; action: NetworkAction }) => void,
  ): Promise<NetworksReply> {
    if (this.pending) return Promise.resolve({ ok: false, why: "in-use" });
    return new Promise((resolve) => {
      const id = randomBytes(8).toString("hex");
      const cancel = clock.later(NETWORKS_TIMEOUT_MS, () =>
        this.end({ ok: false, why: "timeout" }),
      );
      this.pending = {
        id,
        done: (r) => {
          cancel();
          resolve(r);
        },
      };
      try {
        send({ t: "networks", id, action });
      } catch {
        this.end({ ok: false, why: "dropped" });
      }
    });
  }

  /** An answer; one to a request that is over (timed out) changes nothing. */
  answer(m: NetworksResult) {
    if (this.pending?.id !== m.id) return;
    if (m.state) this.end({ ok: true, state: m.state });
    else this.end({ ok: false, why: "refused", error: m.error! });
  }

  /** End the open request, if there is one. */
  end(r: NetworksReply) {
    const p = this.pending;
    this.pending = null;
    p?.done(r);
  }
}

/** The request rate per shrimp key: it outlives a link, so reconnecting does not refill it. */
export class NetworksRate {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  take(key: string, now: number): boolean {
    // A full bucket is the same as none: keep only the shrimps asked lately.
    for (const [k, b] of this.buckets)
      if (b.tokens + ((now - b.at) / 1000) * NETWORKS_RATE >= NETWORKS_BURST)
        this.buckets.delete(k);
    const b = this.buckets.get(key) ?? { tokens: NETWORKS_BURST, at: now };
    const tokens = b.tokens + (Math.max(0, now - b.at) / 1000) * NETWORKS_RATE;
    if (tokens < 1) return false;
    this.buckets.set(key, { tokens: tokens - 1, at: now });
    return true;
  }
}
