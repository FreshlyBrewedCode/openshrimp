import type { RowLink } from "./rows.ts";
import { NO_ASK, type UpdateAsk } from "./update.ts";
import type {
  Define,
  Event,
  HubMessage,
  Patch,
  Scene,
  StopMessage,
  Talk,
} from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import { renderable } from "./renderable.ts";
import type { OlderShown } from "./lifeline.ts";
import type { TrustQuestion } from "./trust.ts";

/**
 * What a device holds, as plain data, and the pure rules that change it. Everything here is a
 * function from (state, message) to a new state: no socket, no timer, no clock but the one the
 * caller passes in. `client.ts` is the thin shell that feeds it; the Rust firmware will follow
 * these same rules (ADR 0003, packages/protocol/README.md).
 *
 * The rules, in one place:
 * - `welcome`: drop every widget (the full state follows), learn the hub's clock.
 * - `define`: a new `id` or `rev` replaces the widget; the same `id` + `rev` again is a no-op.
 * - `patch`: replaces whole prop values, only for the widget's current `rev`.
 * - `scene`: always the whole scene. `forget`: free the widget.
 * - `talk`: the shrimp overlay's state (the talk flow), kept as it comes; `welcome` clears it
 *   (the hub sends it again after the full state when it is not idle).
 * - A choice shows as chosen at once and stays so (patches keep it) until a new `rev` or a
 *   patch to that Choice.
 * - Events carry a number. Ordinary events stay `pending` until the hub's `ack` and are re-sent
 *   after a reconnect. Checklist edits (rows.ts) are single-use.
 */

/**
 * The link as the person sees it:
 * connecting: no answer yet. connected: the hub said `welcome`. reconnecting: it was there and
 * went away. unreachable: it never answered. refused: it answered with a fatal `error`; asking
 * again would not help.
 */
export type Link = "connecting" | "connected" | "reconnecting" | "unreachable" | "refused";

/**
 * Pairing as the simulator shows it (ADR 0010, section 3, "What each side shows"; #125). Null
 * while it is not pairing (connected, or connecting to the hub it pinned).
 */
export type PairingView =
  /** Not paired, no window open: it keeps asking. */
  | { step: "looking" }
  /**
   * In a pairing session: the code to type on the hub, the pairing address its QR code carries,
   * and the wrong codes so far (the byline counts the try under way: "2 of 3").
   */
  | { step: "code"; code: string; hub: string; address: string; failures: number }
  /** The code was typed: the PAKE runs. */
  | { step: "checking"; hub: string }
  /** Paired: the celebration, then it connects. */
  | { step: "paired"; hub: string; name: string }
  /** The code did not match ("Wrong code", 2 s): a new one after the pause. */
  | { step: "failed"; failures: number; until: number }
  /** Three failures: it waits for a press. */
  | { step: "stopped" }
  /** The pinned hub does not answer with its key (replaced, or someone in the middle). */
  | { step: "cant-verify"; hub: string };

export interface Held {
  define: Define;
  /** The same widget as a renderable spec (kept by identity while nothing changes). */
  spec: WidgetSpec;
  /**
   * The option the person chose here, drawn confirmed until the widget goes or is redefined
   * (the "got it": the hub's OS keeps an answered widget a moment before it leaves).
   */
  answered?: { element: string; value: string };
}

export interface Pending {
  event: Event & { n: number };
  /** Device clock (ms) when it was sent. */
  at: number;
}

export interface DeviceState {
  link: Link;
  /** Connection attempts since the last `welcome`. */
  attempts: number;
  /** The hub's version, from `welcome`. */
  hub: string | null;
  /** The link is encrypted (protocol version 3); false: the clear-text version 2. */
  encrypted: boolean;
  /** Pairing on screen (the simulator's own screens, not the hub's); null: not pairing. */
  pairing: PairingView | null;
  /** "Trust firmware from <hub>?" on screen (trust.ts; the client keeps it); null: none. */
  trust: TrustQuestion | null;
  /**
   * "Your hub is older …" (or "Downgrade to <version>?") on screen: the hub keeps this
   * simulator on the lifeline (lifeline.ts; the client keeps it); null: none.
   */
  older: OlderShown | null;
  /** "Update?" (design round 10; update.ts, the client keeps it): the hub's own offer, asked. */
  updateAsk: UpdateAsk;
  /** Hub clock minus device clock (ms): add it to the device clock for the hub's time. */
  clockOffset: number;
  widgets: Record<string, Held>;
  /** Only a negotiated connection can supply a checklist page and its single-use offer. */
  rows: RowLink | null;
  scene: Scene;
  /** The last `error` the hub sent. */
  error: { code: string; message: string } | null;
  /** What the shrimp overlay shows (the hub's talk flow). */
  talk: Talk;
  /**
   * Where `talk` came from: `welcome` carries the talk state as it is (#100; the overlay shows
   * the truth, `sim/overlay.ts` `welcome`), or the hub's `talk` message.
   */
  talkVia: "welcome" | "talk";
  /** The hub reads revisions on answers (its `welcome` carried `talk`, #100): a choice names one. */
  named: boolean;
  /**
   * The hub's shelf level (`welcome`'s `shelf`, ADR 0017): from 1 a `dismiss` on a living widget
   * hides it (#251); 0, an older hub: only a notice is sent away (`sim/hold.ts`).
   */
  shelf: number;
  /** The hub's last `stop` (`n` counts them): the overlay ends a listen on it (`sim/overlay.ts`). */
  stopped: { reason: StopMessage["reason"]; n: number } | null;
  /** Events sent and not yet acknowledged, oldest first. */
  pending: Pending[];
  /** The number the next event gets (0 … 2³² − 1, wrapping). */
  next: number;
}

export const IDLE_TALK: Talk = { t: "talk", state: "idle" };

/** What is on screen before the hub says anything: nothing, calm and black. */
export const EMPTY_SCENE: Scene = { profile: "square-240", layout: "focus", panes: [] };

/** `first`: where event numbering starts; random per boot, so a restart can't repeat numbers. */
export function initial(first: number): DeviceState {
  return {
    link: "connecting",
    attempts: 0,
    hub: null,
    encrypted: false,
    pairing: null,
    trust: null,
    older: null,
    updateAsk: NO_ASK,
    clockOffset: 0,
    rows: null,
    widgets: {},
    scene: EMPTY_SCENE,
    error: null,
    talk: IDLE_TALK,
    talkVia: "talk",
    named: false,
    shelf: 0,
    stopped: null,
    pending: [],
    next: first,
  };
}

/** The device clock corrected by the hub's (from `welcome`): what time values count from. */
export const clockOf = (s: DeviceState, deviceNow: number): number => deviceNow + s.clockOffset;

const hold = (define: Define): Held => ({ define, spec: renderable(define) });

/** Apply one message from the hub; `deviceNow` is the device clock when it arrived (ms). */
export function receive(s: DeviceState, m: HubMessage, deviceNow: number): DeviceState {
  switch (m.t) {
    // Version 2 only: the simulator's clear-text fallback sends an unsigned hello, which gets in
    // on loopback, so the challenge needs no answer. (Version 3 signs the handshake hash.)
    case "challenge":
      return s;
    // The simulator never offers network management or stores credentials.
    case "networks":
      return s;
    case "welcome":
      return {
        ...s,
        link: "connected",
        attempts: 0,
        hub: m.hub,
        clockOffset: m.now - deviceNow,
        rows: null,
        widgets: {},
        scene: EMPTY_SCENE,
        error: null,
        // The talk state as it is now (#100), or an older hub's idle (it sends its state after
        // `welcome` when not idle); a fresh object, so the overlay hears every welcome.
        talk: m.talk ?? { ...IDLE_TALK },
        talkVia: "welcome",
        named: m.talk !== undefined,
        shelf: m.shelf ?? 0,
      };
    case "talk":
      return { ...s, talk: m, talkVia: "talk" };
    // A pairing window on the hub (#132): for version 2 boards paired the old way. The
    // simulator pairs on version 3 by itself (client.ts), so it has nothing to do.
    case "pairing":
      return s;
    // A firmware update over the air (ADR 0015) is for boards: the simulator's "firmware" is the
    // page. On the encrypted link to the pinned hub the client asks "Update?" about the hub's
    // own offer (`auto`, update.ts) and ignores any other (the hub then says it did not answer);
    // here nothing changes. The test receiver is packages/hub/src/update/fake-receiver.ts.
    case "update":
    case "update-cancel":
      return s;
    // The hub's firmware key (ADR 0015): the client asks the person (trust.ts), on the encrypted
    // link to the pinned hub only; nothing to keep here.
    case "firmware-key":
      return s;
    // The hub keeps this simulator on the lifeline (ADR 0015, section 5): the client shows "Your
    // hub is older …" (lifeline.ts); the link stays, updates only.
    case "lifeline":
      return s;
    // Stop streaming audio: the simulator sends none (it has no microphone yet), but the
    // overlay ends its listen (`sim/overlay.ts` `stop`, as the core does): a refused or
    // unavailable listen shows the calm error bubble, `cap` and `busy` the dots.
    case "stop":
      return { ...s, stopped: { reason: m.reason, n: (s.stopped?.n ?? 0) + 1 } };
    case "define": {
      const held = s.widgets[m.id];
      if (held && held.define.rev === m.rev) return s;
      return { ...s, widgets: { ...s.widgets, [m.id]: hold(m) } };
    }
    // The simulator omits hello.gridPatches and receives whole arrays in patch.
    case "grids":
      return s;
    case "patch":
      return patched(s, m);
    case "scene":
      return { ...s, scene: m.scene };
    case "forget": {
      if (!s.widgets[m.id]) return s;
      const { [m.id]: _, ...widgets } = s.widgets;
      return { ...s, widgets };
    }
    case "ack":
      return { ...s, pending: s.pending.filter((p) => p.event.n !== m.n) };
    case "error":
      return {
        ...s,
        error: { code: m.code, message: m.message },
        link: m.fatal ? "refused" : s.link,
      };
  }
}

function patched(s: DeviceState, m: Patch): DeviceState {
  const held = s.widgets[m.id];
  if (!held || held.define.rev !== m.rev) return s;
  const elements = held.define.elements.map((el) =>
    m.set[el.key] ? { ...el, props: { ...el.props, ...m.set[el.key] } } : el,
  );
  const next = hold({ ...held.define, elements, rowDrawing: m.rowDrawing });
  // A patch to the answered Choice itself (new options) is a new question: it starts unanswered.
  if (held.answered && !m.set[held.answered.element]) next.answered = held.answered;
  return { ...s, widgets: { ...s.widgets, [m.id]: next } };
}

/** A connection attempt starts (`connected` is only ever the hub's `welcome`). */
export function attempting(s: DeviceState): DeviceState {
  return { ...s, attempts: s.attempts + 1 };
}

/** The socket closed or never opened: reconnecting if the hub was there, else unreachable. */
export function closed(s: DeviceState): DeviceState {
  if (s.link === "refused") return s;
  return { ...s, link: s.hub !== null ? "reconnecting" : "unreachable" };
}

/** An event without its envelope: what the person did. */
export type Action =
  | { kind: "button"; button: "top" | "middle" | "bottom"; press: "short" | "long" }
  | { kind: "choose"; widget: string; element: string; value: string }
  | { kind: "toggle"; widget: string; element: string; value: boolean }
  | { kind: "dismiss"; widget: string }
  | { kind: "tap"; widget: string }
  | { kind: "shelf" }
  | { kind: "clear" }
  | { kind: "say"; text: string }
  | {
      kind: "talk";
      answer: "yes" | "no" | "dismiss" | "shown" | "hold" | "unshown";
      approval?: string;
      why?: "safe" | "update";
      rev?: number;
    }
  | { kind: "listen-start" }
  | { kind: "listen-end"; text?: string };

/**
 * Number an action and keep it until it is acknowledged. A toggle also shows its new state at
 * once ("the device already shows it"); the hub's patch confirms it. A choice shows as chosen.
 */
export function act(
  s: DeviceState,
  a: Action,
  deviceNow: number,
): { state: DeviceState; event: Event } {
  // A choice names the widget's revision it answered, to a hub that reads it (#100); an older
  // hub's strict schema would refuse the field.
  const held = a.kind === "choose" ? s.widgets[a.widget] : undefined;
  const rev = held && s.named ? { rev: held.define.rev } : {};
  const event = { t: "event", n: s.next, ...a, ...rev } as Event & { n: number };
  let widgets = s.widgets;
  if (a.kind === "toggle") {
    const held = s.widgets[a.widget];
    if (held)
      widgets = patched(s, {
        t: "patch",
        id: a.widget,
        rev: held.define.rev,
        set: { [a.element]: { on: a.value } },
      }).widgets;
  }
  if (a.kind === "choose") {
    const held = s.widgets[a.widget];
    if (held)
      widgets = {
        ...widgets,
        [a.widget]: { ...held, answered: { element: a.element, value: a.value } },
      };
  }
  return {
    event,
    state: {
      ...s,
      widgets,
      next: (s.next + 1) % 2 ** 32,
      pending: [...s.pending, { event, at: deviceNow }],
    },
  };
}

/** Events a device re-sends after a reconnect: the unacknowledged ones that are still fresh. */
export const RESEND_WITHIN_MS = 10_000;

export function resendable(s: DeviceState, deviceNow: number): Event[] {
  return s.pending.filter((p) => deviceNow - p.at <= RESEND_WITHIN_MS).map((p) => p.event);
}

/** Forget events too old to be worth sending (a button pressed a minute ago is not news). */
export function expire(s: DeviceState, deviceNow: number): DeviceState {
  const pending = s.pending.filter((p) => deviceNow - p.at <= RESEND_WITHIN_MS);
  return pending.length === s.pending.length ? s : { ...s, pending };
}
