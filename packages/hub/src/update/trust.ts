import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { toBase64url, type FirmwareKeyOffer, type FirmwareTrust } from "@openshrimp/protocol";
import type { Clock, Log } from "../hub.ts";
import { keyIdOf } from "./manifest.ts";

/**
 * Trusting this hub's firmware key on a shrimp (ADR 0015, section 2; epic #174's task 4): the
 * hub's side. The shrimp is the authority: it keeps the key only after a Yes on its panel
 * (`shrimp_core::update::trust`) and checks every manifest's signature itself. The hub only
 * offers its key, follows the answer, and remembers what each shrimp said, so `device update` can
 * say in words, before it sends a byte, that a shrimp does not trust this hub's key yet.
 *
 * - **At pairing** the key rides in `paired` (pairing.ts); the shrimp asks after it pinned the
 *   hub and answers over its first `NK` link ([`offeredAtPairing`]).
 * - **Later**, the owner asks (`openshrimp device trust-firmware <name>`, [`ask`]): the hub sends
 *   `firmware-key` over the encrypted link of the connected, paired shrimp. This is how a shrimp
 *   paired before the key existed is asked (open point 1), and how the shrimp hears that the
 *   hub's key changed (open point 2: the shrimp words its question as a new key).
 * - **Only an answer the hub asked for counts** ([`answer`]): a `firmware-trust` with no ask open
 *   for that shrimp and that key (unsolicited, or a repeat of one already taken) changes nothing.
 * - **Pairing again starts over** ([`paired`]): what the shrimp said before is forgotten, as the
 *   shrimp forgot the key with the hub binding (open point 3).
 *
 * ADR 0015's open points 1 to 3 are not decided: this follows its recommendations.
 */

/** An ask the shrimp has not answered for this long is over (`timeout`); a later answer is
 * unsolicited, and the owner asks again (the shrimp then answers `trusted` at once if it said Yes). */
export const ASK_MS = 10 * 60_000;

/** What the hub knows each shrimp (by its device key) trusts: the key id (hex) of this hub's
 * firmware key it said `trusted` for. */
export interface TrustRecords {
  get(deviceKey: string): string | null;
  set(deviceKey: string, keyId: string | null): void;
}

export function memoryTrust(): TrustRecords {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)),
  };
}

/** The records in a JSON file (`<data dir>/firmware-trust.json`), written whole on every change. */
export function fileTrust(path: string): TrustRecords {
  let all: Record<string, string> = {};
  if (existsSync(path)) {
    try {
      all = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    } catch {
      all = {};
    }
  }
  return {
    get: (k) => (typeof all[k] === "string" ? all[k] : null),
    set: (k, v) => {
      const next = { ...all };
      if (v === null) delete next[k];
      else next[k] = v;
      all = next;
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

/** Where an ask stands: `sent` (offered, no answer yet), then the shrimp's word, or the hub's
 * (`timeout`: no answer within {@link ASK_MS}, or another ask took its place). */
export type AskState = "sent" | "asking" | "trusted" | "declined" | "busy" | "timeout";

/** The key id people see and manifests name (hex). */
export const keyIdHex = (key: Uint8Array) => Buffer.from(keyIdOf(key)).toString("hex");

/** What the hub core gives for one connected shrimp (update/updates.ts `UpdatePeer`). */
export interface TrustPeer {
  connection: number;
  key: string;
  name: string;
  send(message: FirmwareKeyOffer): void;
}

class Ask {
  state: AskState = "sent";
  private waiters: (() => void)[] = [];
  cancelTimer: () => void = () => {};
  constructor(
    readonly id: number,
    readonly deviceKey: string,
    readonly name: string,
    /** This hub's firmware key (base64url) and its id. */
    readonly key: string,
    readonly keyId: string,
    readonly via: "pairing" | "owner",
  ) {}

  get over(): boolean {
    return ["trusted", "declined", "busy", "timeout"].includes(this.state);
  }

  set(state: AskState) {
    this.state = state;
    for (const w of this.waiters.splice(0)) w();
  }

  /** The state once it changes from `after` (or now if it did), waiting at most `waitMs`. */
  async next(after: AskState | null, waitMs: number): Promise<AskState> {
    if (this.state !== after || this.over || waitMs <= 0) return this.state;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, waitMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
    return this.state;
  }
}

export type AskResult = { ok: true; id: number; keyId: string } | { ok: false; error: string };

export class FirmwareTrustAsks {
  /** The open ask per shrimp (by its device key): one at a time. */
  private open = new Map<string, Ask>();
  private byId = new Map<number, Ask>();
  private nextId = 1;

  constructor(
    private readonly clock: Clock,
    private readonly log: Log,
    readonly records: TrustRecords = memoryTrust(),
  ) {}

  /** Does the shrimp trust this hub's key `keyId`? `other`: it said Yes to another key of this
   * hub (before a move or a rotation); `none`: to none, as far as this hub knows. */
  trusts(deviceKey: string, keyId: string): "yes" | "other" | "none" {
    const kept = this.records.get(deviceKey);
    return kept === null ? "none" : kept === keyId ? "yes" : "other";
  }

  /** A shrimp paired (again): what it said before is gone, as its key went with the binding. */
  paired(deviceKey: string) {
    this.records.set(deviceKey, null);
    this.close(deviceKey);
  }

  /**
   * The pairing core sent this hub's firmware key in `paired` to the shrimp with `deviceKey`: its
   * answer comes over its first encrypted link, and counts.
   */
  offeredAtPairing(deviceKey: string, name: string, key: Uint8Array) {
    this.paired(deviceKey);
    this.start(deviceKey, name, key, "pairing");
    this.log(`firmware key: offered to ${name} at pairing; it asks on its screen`);
  }

  /** The owner asks a connected shrimp to trust this hub's firmware key `key` (the CLI). */
  ask(peer: TrustPeer, key: Uint8Array): AskResult {
    const a = this.start(peer.key, peer.name, key, "owner");
    peer.send({ t: "firmware-key", key: a.key });
    this.log(`firmware key: asking ${peer.name} to trust key id ${a.keyId}`);
    return { ok: true, id: a.id, keyId: a.keyId };
  }

  /** An ask by its id (the CLI follows it). */
  get(id: number): Ask | undefined {
    return this.byId.get(id);
  }

  /** A `firmware-trust` from a connected shrimp: it counts only for an ask that is open. */
  answer(peer: { key: string; name: string }, m: FirmwareTrust) {
    const a = this.open.get(peer.key);
    if (!a || a.over || a.key !== m.key) {
      this.log(
        `firmware key: ${peer.name} says "${m.state.slice(0, 20)}" about a key this hub did not ask about now; ignored`,
      );
      return;
    }
    switch (m.state) {
      case "asking":
        if (a.state === "sent") a.set("asking");
        return;
      case "trusted":
        this.records.set(peer.key, a.keyId);
        this.log(`firmware key: ${peer.name} trusts key id ${a.keyId} (a Yes on its screen)`);
        return this.end(a, "trusted");
      case "declined":
        this.log(`firmware key: ${peer.name} said No; it keeps the release keys only`);
        return this.end(a, "declined");
      case "busy":
        return this.end(a, "busy");
      default:
        // A state a newer shrimp says (lenient, as the lifeline): noted, nothing changes.
        this.log(
          `firmware key: ${peer.name} says "${m.state.slice(0, 20)}"; this hub does not know it`,
        );
    }
  }

  private start(deviceKey: string, name: string, key: Uint8Array, via: Ask["via"]): Ask {
    this.close(deviceKey);
    const a = new Ask(this.nextId++, deviceKey, name, toBase64url(key), keyIdHex(key), via);
    this.open.set(deviceKey, a);
    this.byId.set(a.id, a);
    a.cancelTimer = this.clock.later(ASK_MS, () => {
      if (!a.over) this.end(a, "timeout");
    });
    return a;
  }

  private close(deviceKey: string) {
    const a = this.open.get(deviceKey);
    if (a && !a.over) this.end(a, "timeout");
    this.open.delete(deviceKey);
  }

  private end(a: Ask, state: AskState) {
    a.cancelTimer();
    a.set(state);
    if (this.open.get(a.deviceKey) === a) this.open.delete(a.deviceKey);
  }
}

/** The words for an ask's state, for the owner. */
export function askText(state: AskState, name: string): string {
  switch (state) {
    case "sent":
      return `Sent; waiting for ${name}…`;
    case "asking":
      return `${name} asks on its screen: hold the right button for Yes (the left one for No).`;
    case "trusted":
      return `${name} trusts this hub's firmware key: openshrimp device update ${name} <image.bin> works now.`;
    case "declined":
      return `${name} said No: it installs release firmware only. Ask again with openshrimp device trust-firmware ${name}.`;
    case "busy":
      return `${name} is asking another firmware-key question on its screen; answer that one first.`;
    case "timeout":
      return `${name} did not answer within ${ASK_MS / 60_000} minutes.`;
  }
}
