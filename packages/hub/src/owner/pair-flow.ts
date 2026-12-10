import { randomBytes } from "node:crypto";
import { parsePairingAddress, type OwnerResults, type PairProof } from "@openshrimp/protocol";
import type { DeviceStore } from "../devices.ts";
import type { Clock } from "../hub.ts";
import type {
  NewDevice,
  PairingEvent,
  PairingFlow,
  PairingSecret,
  PendingPairing,
} from "../pairing.ts";

/**
 * Pairing a shrimp from the phone (ADR 0010's PWA flows, ADR 0014 section 3): a `PairingFlow`
 * whose secret comes over the owner link (the six digits typed on the phone, or the scanned QR
 * code's address) and whose name the hub chooses and stores itself (`shrimp`, `shrimp-2`, …; a
 * shrimp paired before keeps its name). The hub writes `devices.json` for this flow, under its
 * lock (devices.ts); the CLI stays the writer of its own flows.
 *
 * `submit` hands the proof to the shrimp asking now (waiting a moment for one to ask) and
 * resolves with what came of it: paired, a wrong code (the shrimp shows a new one; three close
 * the window), no shrimp asking, or the window closed.
 */

/** How long a proof waits for a shrimp to ask (it asks every two seconds while a window is open). */
export const SUBMIT_WAIT_MS = 10_000;

type Outcome = OwnerResults["pair-submit"];

export class OwnerPairFlow implements PairingFlow {
  readonly id = `pair-${randomBytes(6).toString("hex")}`;
  closed = false;
  private secretWaiter: ((s: PairingSecret) => void) | null = null;
  private asking: (() => void)[] = [];
  private outcome: ((o: Outcome) => void) | null = null;

  constructor(
    private readonly o: {
      store: DeviceStore;
      clock: Clock;
      /** Progress, for the phone's screen (an `event` on the owner link). */
      event: (e: PairingEvent) => void;
    },
  ) {}

  // ---------- the core's side ----------

  secret(_pending: PendingPairing, signal: AbortSignal): Promise<PairingSecret> {
    return new Promise((resolve, reject) => {
      this.secretWaiter = resolve;
      for (const w of this.asking.splice(0)) w();
      signal.addEventListener("abort", () => {
        if (this.secretWaiter === resolve) this.secretWaiter = null;
        reject(new Error("ended"));
      });
    });
  }

  name(device: NewDevice, _signal: AbortSignal): Promise<string> {
    const info = {
      via: device.via === "qr" ? ("qr" as const) : ("code" as const),
      device: device.device,
      profile: device.profile,
      firmware: device.firmware,
    };
    const store = this.o.store;
    const known = store.nameOf(device.key);
    const name =
      known ?? store.freeName(device.firmware.startsWith("lab") ? "simulator" : "shrimp");
    return Promise.resolve(store.pair(name, device.key, info).record.name);
  }

  report(e: PairingEvent) {
    this.o.event(e);
    const done = this.outcome;
    if (e.kind === "closed") this.closed = true;
    if (!done) return;
    if (e.kind === "paired") this.settle({ ok: true, shrimp: e.name });
    else if (e.kind === "wrong-code")
      this.settle(
        e.left > 0
          ? { ok: false, reason: "wrong-code", triesLeft: e.left }
          : { ok: false, reason: "paused" },
      );
    else if (e.kind === "dropped") this.settle({ ok: false, reason: "no-shrimp" });
    else if (e.kind === "closed")
      this.settle({ ok: false, reason: e.reason === "failures" ? "paused" : "closed" });
  }

  private settle(o: Outcome) {
    const done = this.outcome;
    this.outcome = null;
    done?.(o);
  }

  // ---------- the phone's side ----------

  /** The proof for the shrimp asking now (waiting `SUBMIT_WAIT_MS` for one). */
  async submit(proof: PairProof): Promise<Outcome> {
    if (this.closed) return { ok: false, reason: "closed" };
    if (this.outcome) return { ok: false, reason: "no-shrimp" };
    let secret: PairingSecret;
    if (proof.kind === "code") secret = { via: "code", digits: proof.code };
    else {
      const a = parsePairingAddress(proof.address);
      if (!a) return { ok: false, reason: "no-shrimp" };
      secret = { via: "qr", secret: a.secret, deviceKey: a.key };
    }
    if (!this.secretWaiter) {
      const asked = await new Promise<boolean>((resolve) => {
        const cancel = this.o.clock.later(SUBMIT_WAIT_MS, () => {
          this.asking = this.asking.filter((w) => w !== ready);
          resolve(false);
        });
        const ready = () => {
          cancel();
          resolve(true);
        };
        this.asking.push(ready);
      });
      if (!asked || !this.secretWaiter || this.closed) return { ok: false, reason: "no-shrimp" };
    }
    const give = this.secretWaiter;
    this.secretWaiter = null;
    return new Promise<Outcome>((resolve) => {
      this.outcome = resolve;
      give(secret);
    });
  }
}
