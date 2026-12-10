/**
 * Who answered an approval (talk.ts `answer`), and whether that answer may approve a tool of a
 * connection: something the hub does in the outside world on the person's behalf (#129).
 *
 * The hub's own approvals (an app, the harness's own tools) keep #117's rule: a Yes from a device
 * that may talk (`mayTalk`) or from `openshrimp say --yes` on this machine; never from a token.
 *
 * **A connection's tool, and loosening its setting, are stricter:** a Yes counts only from
 *   - **this machine's CLI key** (`openshrimp say --yes`, the local key in the data dir), or
 *   - **a device on an encrypted, paired link** (epic #103: ADR 0010's Noise link, #121, #125).
 *
 * Never from an unencrypted device, whatever the flags: `--remote-talk` opens talking, not this.
 * Not from a device on loopback either: any process on the machine can be the unsigned simulator.
 * A No counts from anyone who may answer at all.
 */
export type AnswerSource =
  /** `openshrimp say --yes | --no` with the local key. */
  | { kind: "cli" }
  /** A bearer token (an agent): it may say No, never Yes. */
  | { kind: "token"; name: string }
  /**
   * A device over its link. `lan`: the LAN listener; `proxied`: behind an `--allow-host` name.
   * `encryptedAndPaired`: see `deviceIsEncryptedAndPaired`.
   */
  | {
      kind: "device";
      device: string;
      lan?: boolean;
      proxied?: boolean;
      encryptedAndPaired?: boolean;
    };

export type DeviceSource = Extract<AnswerSource, { kind: "device" }>;

/**
 * THE SEAM for link encryption and pairing (#121, #125; not on this branch yet). Today no device
 * link is encrypted, so no device may approve an outside action: false, always, whatever the
 * source claims. When the encrypted link lands (the restack), this becomes
 * `s.encryptedAndPaired === true`, and hub.ts sets that field on a device's answer from
 * `link.secure !== undefined && paired` (the same test as `mayTalk` there).
 */
export function deviceIsEncryptedAndPaired(_s: DeviceSource): boolean {
  return false;
}

/** Whether a Yes from this source approves a connection's tool (or loosening a setting). */
export function mayApproveOutside(
  s: AnswerSource | undefined,
  encryptedAndPaired: (s: DeviceSource) => boolean = deviceIsEncryptedAndPaired,
): boolean {
  if (!s) return false;
  if (s.kind === "cli") return true;
  if (s.kind === "device") return encryptedAndPaired(s);
  return false;
}

/** Why a Yes did not count, for the answerer (the API's error, the log). */
export const OUTSIDE_YES_ONLY =
  "this question is about an outside service: a yes counts only from openshrimp say --yes on the hub's machine (or, once its link is encrypted and paired, the shrimp)";

/** An approval the hub asks itself (a connection's tool, loosening a setting): talk.ts shows it. */
export interface OutsideAsk {
  /** For the log: `mail/send_mail`. */
  tool: string;
  /** The bubble's question (short). */
  question: string;
}

/**
 * How it ended. `nobody`: no exchange is open to ask in (the brain called outside a turn, or
 * the user closed it); `busy`: another question is open, or the brain's own turn may not
 * interrupt the user's exchange. Anything but a counted Yes means: not done.
 */
export type OutsideAnswer =
  | { yes: true; by: string }
  | { yes: false; why: "no" | "time-out" | "nobody" | "busy" | "dismissed"; by?: string };

/** What the connections need from the talk flow. */
export interface OutsideAsker {
  askOutside(a: OutsideAsk): Promise<OutsideAnswer>;
  /** A connection's result reached the brain: its session now holds content from outside. */
  markUntrusted(): void;
}
