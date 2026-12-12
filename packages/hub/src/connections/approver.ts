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
 *
 * **Loosening a setting (asks → runs) needs a Yes on a shrimp** (`mayConfirmLoosening`): the
 * CLI key, or an encrypted, paired device whose record trusts it (every paired device by default
 * since the user's decision of 2026-12-10 on #104; `device trust <name> off` takes it back for
 * one). The guard is against the agent loosening its own rules: its request is an ordinary ask.
 * One outside action's Yes stays with `mayApproveOutside`.
 */

import type { Question } from "../question.ts";

export type AnswerSource =
  /** `openshrimp say --yes | --no` with the local key. */
  | { kind: "cli" }
  /**
   * The owner's phone (ADR 0014): a key of kind `phone` signed in with the owner role, on the
   * encrypted link (the role exists only there). A paired phone is a trusted device (the user's
   * decision of 2026-12-10, #104): its Yes counts for an outside action and, unless `device trust
   * <name> off`, as a Yes on a shrimp for a loosening the agent asked for.
   */
  | { kind: "phone"; name: string; trusted: boolean }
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
      /**
       * Encrypted, paired, and its record trusts it: its Yes counts as "a Yes on a shrimp"
       * (devices.ts `trustOf`: every paired device unless `device trust <name> off`). Absent:
       * false.
       */
      shrimp?: boolean;
    };

export type DeviceSource = Extract<AnswerSource, { kind: "device" }>;

/**
 * A device on an encrypted, paired link: hub.ts sets `encryptedAndPaired` on a device's answer
 * from `link.secure !== undefined && paired` (protocol version 3, Noise, #121; a key in the
 * paired devices, #125): the same test as `mayTalk`'s clause, never widened by `--remote-talk`.
 * An unencrypted (version 2) device, an unpaired version 3 key and an unsigned simulator under
 * `--dev` all answer with it false.
 */
export function deviceIsEncryptedAndPaired(s: DeviceSource): boolean {
  return s.encryptedAndPaired === true;
}

/** Whether a Yes from this source approves one call of a connection's tool. */
export function mayApproveOutside(s: AnswerSource | undefined): boolean {
  if (!s) return false;
  if (s.kind === "cli") return true;
  if (s.kind === "phone") return true;
  if (s.kind === "device") return deviceIsEncryptedAndPaired(s);
  return false;
}

/**
 * Whether a Yes from this source may loosen a setting (a tool from asks to runs): a Yes on a
 * shrimp. Stricter than `mayApproveOutside`: a paired device set to `device trust <name> off`
 * does not count.
 */
export function mayConfirmLoosening(s: AnswerSource | undefined): boolean {
  if (!mayApproveOutside(s)) return false;
  return (
    s!.kind === "cli" ||
    (s!.kind === "phone" && s!.trusted) ||
    (s!.kind === "device" && s!.shrimp === true)
  );
}

/** Why a Yes to a loosening did not count, for the answerer (the API's error, the log). */
export const SHRIMP_YES_ONLY =
  "loosening a setting needs a yes on a shrimp (a trusted paired device, or openshrimp say --yes on the hub's machine); this device is set to not trusted (openshrimp device trust <name> on)";

/** Why a Yes did not count, for the answerer (the API's error, the log). */
export const OUTSIDE_YES_ONLY =
  "this question is about an outside service: a yes counts only from openshrimp say --yes on the hub's machine or a paired shrimp on an encrypted link";

/** An approval the hub asks itself (a connection's tool, loosening a setting): talk.ts shows it. */
export interface OutsideAsk {
  /** For the log: `mail/send_mail`. */
  tool: string;
  /** Loosening a setting (asks → runs): only a Yes on a shrimp counts (`mayConfirmLoosening`). */
  loosening?: boolean;
  /** Which tool a loosening is about (the phone shows the ask where that tool stands). */
  loosen?: { connection: string; tool: string };
  /**
   * The question, written by the hub (question.ts: a headline, the detail, the bubble's text);
   * a plain string is a sentence of the hub's own.
   */
  question: Question | string;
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
  /**
   * A server asked during a call (`tool`: `mail/send_mail (the server asks)`): its whole text,
   * for the brain log. `answeredBy`: the counted Yes to the hub's own question for that same
   * call answered it (nobody was asked again); null: the person is asked now.
   */
  noteServerAsks?(tool: string, text: string, answeredBy: string | null): void;
}
