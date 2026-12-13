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
 * - **Only an answer about a key the hub offered counts** ([`answer`]): the key this hub last
 *   offered that shrimp (at pairing or by the owner's ask). An answer that comes after the hub
 *   stopped waiting still counts (a late `asking` opens the ask again; a late `trusted` is
 *   recorded): the question stays open on the shrimp, and the record follows what the shrimp
 *   keeps. A `firmware-trust` about any other key changes nothing.
 * - **Pairing again starts over** ([`paired`]): what the shrimp said before is forgotten, as the
 *   shrimp forgot the key with the hub binding (open point 3), also when the hub had no key to
 *   offer at that pairing. So does `device remove` ([`prune`]).
 * - **The shrimp decides when to ask:** after a No it does not ask again until it restarts or
 *   pairs again, and answers `declined-earlier`; the hub says so in words. After a No to a new
 *   key it still trusts the earlier one, and the hub says that too.
 * - **A shrimp too old to know `firmware-key`** ignores it: the owner's ask ends at once with
 *   `no-reply` when nothing came back within {@link REPLY_MS} (a shrimp that knows it answers at
 *   once, `asking` at least). `hello` cannot say it: its schema is strict, so a new field there
 *   would lock newer firmware out of older hubs.
 *
 * ADR 0015's open points 1 to 3 are not decided: this follows its recommendations.
 */

/** An ask the shrimp has not answered for this long is over (`timeout`); a later answer is
 * unsolicited, and the owner asks again (the shrimp then answers `trusted` at once if it said Yes). */
export const ASK_MS = 10 * 60_000;

/** A shrimp that knows `firmware-key` answers the owner's ask at once; nothing back within this
 * long means its firmware is older (it ignores the message), and the ask ends `no-reply`. */
export const REPLY_MS = 15_000;

/** What the hub knows each shrimp (by its device key) trusts: the key id (hex) of this hub's
 * firmware key it said `trusted` for. */
export interface TrustRecords {
  get(deviceKey: string): string | null;
  set(deviceKey: string, keyId: string | null): void;
  /** The device keys with a record. */
  keys(): string[];
}

export function memoryTrust(): TrustRecords {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)),
    keys: () => [...m.keys()],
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
    keys: () => Object.keys(all),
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
export type AskState =
  | "sent"
  | "asking"
  | "trusted"
  | "declined"
  | "declined-earlier"
  | "busy"
  | "no-reply"
  | "timeout";

/** The key id people see and manifests name (hex). */
export const keyIdHex = (key: Uint8Array) => Buffer.from(keyIdOf(key)).toString("hex");

/** The key's short fingerprint as the shrimp's question shows it (`shrimp_core::update::trust::
 * fingerprint`): the key id's first 8 hex digits in two groups ("5bb8 534e"). */
export const keyFingerprint = (key: Uint8Array) => idFingerprint(keyIdHex(key));

/** {@link keyFingerprint} from a key id (hex). */
export const idFingerprint = (keyId: string) => `${keyId.slice(0, 4)} ${keyId.slice(4, 8)}`;

/** A string a device sent, for a log line: quoted and escaped (no line breaks), and short. */
const said = (s: string) => JSON.stringify(s.slice(0, 40));

/** What the hub core gives for one connected shrimp (update/updates.ts `UpdatePeer`). */
export interface TrustPeer {
  connection: number;
  key: string;
  name: string;
  send(message: FirmwareKeyOffer): void;
}

class Ask {
  state: AskState = "sent";
  /** On a No: the fingerprint of the other key of this hub the shrimp still trusts (as the hub
   * knows it), if any. */
  earlier?: string;
  /** The shrimp showed a question for this key before this ask (an earlier ask of the same key
   * reached `asking` and the shrimp never answered): its `asking` now means the question from
   * before is still open, not a new one. */
  still = false;
  /** This ask reached `asking`. */
  asked = false;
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
    return this.state !== "sent" && this.state !== "asking";
  }

  set(state: AskState) {
    this.state = state;
    if (state === "asking") this.asked = true;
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

export type AskResult =
  | { ok: true; id: number; keyId: string; fingerprint: string }
  | { ok: false; error: string };

export class FirmwareTrustAsks {
  /** The open ask per shrimp (by its device key): one at a time. */
  private open = new Map<string, Ask>();
  /** The last ask per shrimp, open or over: the key this hub last offered it. Only answers about
   * that key count; until the shrimp pairs again or is removed. */
  private last = new Map<string, Ask>();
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
    this.last.delete(deviceKey);
  }

  /** Drops the records of devices that are no longer paired (`device remove`): `isPaired` says. */
  prune(isPaired: (deviceKey: string) => boolean) {
    for (const k of this.records.keys())
      if (!isPaired(k)) {
        this.records.set(k, null);
        this.close(k);
      }
    for (const k of [...this.last.keys()])
      if (!isPaired(k)) {
        this.close(k);
        this.last.delete(k);
      }
  }

  /**
   * The pairing core sent `paired` to the shrimp with `deviceKey`, with this hub's firmware key
   * (`key`) or without one (null: the hub had none to hand). Either way the shrimp's earlier word
   * is gone (its new pin dropped the key it kept). With a key, its answer comes over its first
   * encrypted link, and counts.
   */
  offeredAtPairing(deviceKey: string, name: string, key: Uint8Array | null) {
    this.paired(deviceKey);
    if (!key) {
      this.log(
        `firmware key: ${name} paired again with no key offered; it trusts none of this hub's`,
      );
      return;
    }
    this.start(deviceKey, name, key, "pairing");
    this.log(
      `firmware key: offered to ${name} at pairing (key ${keyFingerprint(key)}); it asks on its screen`,
    );
  }

  /** The owner asks a connected shrimp to trust this hub's firmware key `key` (the CLI). */
  ask(peer: TrustPeer, key: Uint8Array): AskResult {
    const a = this.start(peer.key, peer.name, key, "owner");
    peer.send({ t: "firmware-key", key: a.key });
    this.log(`firmware key: asking ${peer.name} to trust key id ${a.keyId}`);
    // A shrimp that knows the message answers at once; one too old ignores it.
    const cancel = this.clock.later(REPLY_MS, () => {
      if (a.state === "sent") this.end(a, "no-reply");
    });
    const end = a.cancelTimer;
    a.cancelTimer = () => {
      cancel();
      end();
    };
    return { ok: true, id: a.id, keyId: a.keyId, fingerprint: keyFingerprint(key) };
  }

  /** An ask by its id (the CLI follows it). */
  get(id: number): Ask | undefined {
    return this.byId.get(id);
  }

  /**
   * A `firmware-trust` from a connected shrimp: it counts only for the key this hub last offered
   * that shrimp, once. One that comes after the hub stopped waiting (`no-reply`, `timeout`) still
   * counts: `asking` opens the ask again, `trusted` is recorded, a No is noted.
   */
  answer(peer: { key: string; name: string }, m: FirmwareTrust) {
    const a = this.last.get(peer.key);
    // An ask the shrimp answered already is final: a repeat changes nothing.
    const answered = a?.over && a.state !== "no-reply" && a.state !== "timeout";
    if (!a || a.key !== m.key || answered) {
      this.log(
        `firmware key: ${peer.name} says ${said(m.state)} about a key this hub did not offer it, or answered already; ignored`,
      );
      return;
    }
    const late = a.over ? " (after the hub stopped waiting)" : "";
    switch (m.state) {
      case "asking":
        if (a.over) {
          this.log(`firmware key: ${peer.name} asks on its screen after all${late}`);
          this.reopen(a);
        } else if (a.state === "sent") a.set("asking");
        return;
      case "trusted":
        this.records.set(peer.key, a.keyId);
        this.log(
          `firmware key: ${peer.name} trusts key id ${a.keyId} (a Yes on its screen)${late}`,
        );
        return this.end(a, "trusted");
      case "declined":
      case "declined-earlier": {
        const kept = this.records.get(peer.key);
        a.earlier = kept !== null && kept !== a.keyId ? idFingerprint(kept) : undefined;
        const still = a.earlier
          ? `it still trusts this hub's earlier key ${a.earlier}, not the new key ${idFingerprint(a.keyId)}`
          : "it installs release firmware only";
        this.log(
          m.state === "declined"
            ? `firmware key: ${peer.name} said No${late}; ${still}, and does not ask again until it restarts`
            : `firmware key: ${peer.name} was not asked: it said No earlier and asks again only after a restart; ${still}`,
        );
        return this.end(a, m.state);
      }
      case "busy":
        return this.end(a, "busy");
      default:
        // A state a newer shrimp says (lenient, as the lifeline): noted, nothing changes.
        this.log(`firmware key: ${peer.name} says ${said(m.state)}; this hub does not know it`);
    }
  }

  private start(deviceKey: string, name: string, key: Uint8Array, via: Ask["via"]): Ask {
    this.close(deviceKey);
    const a = new Ask(this.nextId++, deviceKey, name, toBase64url(key), keyIdHex(key), via);
    // The shrimp keeps its question open (on a lit screen) until a press answers it, through
    // the hub's own time-outs: asked again for the same key, it says `asking` for that one.
    const before = this.last.get(deviceKey);
    a.still =
      via === "owner" &&
      !!before &&
      before.key === a.key &&
      before.asked &&
      (before.state === "timeout" || before.state === "asking");
    this.open.set(deviceKey, a);
    this.last.set(deviceKey, a);
    this.byId.set(a.id, a);
    a.cancelTimer = this.clock.later(ASK_MS, () => {
      if (!a.over) this.end(a, "timeout");
    });
    return a;
  }

  /** An ask that ended without the shrimp's word (`no-reply`, `timeout`) and that the shrimp now
   * asks after all: open again, for another {@link ASK_MS}. */
  private reopen(a: Ask) {
    this.open.set(a.deviceKey, a);
    a.set("asking");
    a.cancelTimer = this.clock.later(ASK_MS, () => {
      if (!a.over) this.end(a, "timeout");
    });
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

/** What a shrimp that said No still installs: release firmware, and firmware signed with this
 * hub's earlier key if it still trusts one (`earlier`: that key's fingerprint). */
function still(fingerprint: string, earlier?: string): string {
  return earlier
    ? `it still trusts this hub's earlier firmware key ${earlier}${fingerprint ? `, not the new key ${fingerprint}` : ""}: firmware signed with the earlier key still installs, as does release firmware.`
    : "it installs release firmware only.";
}

/** The words for an ask's state, for the owner. `fingerprint`: the key's, as the question shows
 * it; `earlier`: after a No, the fingerprint of the earlier key of this hub the shrimp still
 * trusts; `open`: its `asking` is the question from an earlier ask, still open. */
export function askText(
  state: AskState,
  name: string,
  fingerprint = "",
  earlier?: string,
  open = false,
): string {
  switch (state) {
    case "sent":
      return `Sent; waiting for ${name}…`;
    case "asking":
      if (open)
        return `${name} still has the question from before open (it shows on its lit screen)${fingerprint ? `, about key ${fingerprint}` : ""}: if that is the key it shows, hold the right button for Yes (the left one for No).`;
      return `${name} asks on its screen${fingerprint ? ` about key ${fingerprint}` : ""}: if that is the key it shows, hold the right button for Yes (the left one for No).`;
    case "trusted":
      return `${name} trusts this hub's firmware key: openshrimp device update ${name} <image.bin> works now.`;
    case "declined":
      return `${name} said No: ${still(fingerprint, earlier)} It does not ask again until it restarts (Power off on its screen, then on); then ask again with openshrimp device trust-firmware ${name}.`;
    case "declined-earlier":
      return `${name} did not ask: it was told No earlier and asks again only after a restart (Power off on its screen, then on); then run openshrimp device trust-firmware ${name} again.${earlier ? ` Meanwhile ${still(fingerprint, earlier)}` : ""}`;
    case "no-reply":
      return `${name} did not reply: its firmware is likely older than trusting the hub's key. Update it with release firmware first (openshrimp device update ${name} <image.bin> --manifest <release manifest>), or by cable. If it asks on its screen after all, its answer still counts.`;
    case "busy":
      return `${name} is asking another firmware-key question on its screen; answer that one first.`;
    case "timeout":
      return `${name} did not answer within ${ASK_MS / 60_000} minutes.`;
  }
}
