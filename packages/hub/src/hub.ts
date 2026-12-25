import { BRAIN_OWNER } from "./brain/brain.ts";
import { gridChange, GridBatch } from "./grid-patches.ts";
import { errorMs, QUESTION_TAKES_MS } from "./bubble-time.ts";
import { randomBytes } from "node:crypto";
import {
  createState,
  nextDeadline,
  onScreen,
  orderHold,
  osSurface,
  putAwayAs,
  reduce,
  sceneOf,
  shelfItemId,
  shelfSpec,
  shelved,
  type OsInput,
  type Scene,
  type OsState,
  type PutAway,
  type WidgetEntry,
} from "@openshrimp/os";
import {
  encode,
  fullySpoken,
  HelloHead,
  isPairingType,
  lifelineFromDevice,
  OLDEST_FULL_VERSION,
  MAX_DEVICE_MESSAGE,
  MAX_NETWORKS_RESULT,
  parseBinaryFrame,
  parseDeviceMessage,
  PLAIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SHELF_LEVEL,
  SHELF_WIDGET,
  type Ack,
  type ERROR_CODES,
  type Event,
  type Hello,
  type HubMessage,
  type NetworkAction,
  type RowOffer,
  type SetRowEvent,
  type StopMessage,
  type Talk,
  type FirmwareTrust,
  type LifelineImage,
  type UpdateRequest,
  type UpdateState,
} from "@openshrimp/protocol";
import {
  formatIssues,
  INTERACTIVE,
  PROFILE_IDS,
  SCHEMA_VERSION,
  validateWidget,
  type ElementType,
  type WidgetSpec,
} from "@openshrimp/schema";
import {
  compile,
  diff,
  FULL_SUPPORT,
  getPointer,
  missingBindings,
  setPointer,
  shapeOf,
  type CompiledWidget,
  type Support,
} from "./compile.ts";
import {
  challenge,
  checkSignIn,
  describeDevice,
  memoryDirectory,
  printable,
  SIGN_IN_FAIL_DELAY_MS,
  type DeviceDirectory,
  type DeviceIdentity,
} from "./device-auth.ts";
import { catalog1Support, COMPAT_CATALOG, toCatalog1 } from "./catalog1.ts";
import { AttentionOrder, DEFAULT_ORDER, type OrderSettings } from "./order.ts";
import { LinkNetworks, NetworksRate, type NetworksReply } from "./networks.ts";
import { RefusalLog } from "./refusal-log.ts";
import { isSimulator } from "./devices.ts";
import type { VoiceInput } from "./voice/voice.ts";
import { REFUSED, REQUEST_MS, type UpdatePeer } from "./update/updates.ts";

/** At most one patch per widget per this many ms (≤ 2/s); the last value wins. */
export const PATCH_INTERVAL_MS = 500;
/** A device that sends no `hello` within this is closed. */
export const HELLO_TIMEOUT_MS = 5000;
/** Event numbers remembered per device, to drop re-sent events. */
const SEEN_EVENTS = 64;

/** The hub's clock and timers, injectable so tests run on a manual clock. */
export interface Clock {
  now(): number;
  /** Run `fn` after `ms`; returns a cancel function. */
  later(ms: number, fn: () => void): () => void;
}
export const systemClock: Clock = {
  now: () => Date.now(),
  later: (ms, fn) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export type Log = (line: string) => void;

/**
 * Who a device is to the talk flow (talk ownership, #100): `who` names the device across its
 * connections (its key, or its id when it is unsigned), `connection` is this connection
 * (`Hub.talkNoteTo`), `device` describes it for the log.
 */
export interface TalkParty {
  device: string;
  who: string;
  connection: number;
}

/** What a device says to the talk flow: a sentence, or an answer to the overlay (talk.ts). */
export type TalkInput =
  | ({ kind: "say"; text: string } & TalkParty)
  | ({
      kind: "answer";
      /**
       * `shown` and `hold` (design round 8) only from firmware that a `paced` reply told: the
       * reply's bar ran out; the person holds the bubble.
       */
      answer: "yes" | "no" | "dismiss" | "shown" | "hold" | "unshown";
      approval?: string;
      /** With `unshown`: what stands above the approval on the device (safe mode, an update). */
      why?: "safe" | "update";
      /** The device's name in the hub's list, if it has one (`unshown`: the phone's list). */
      name?: string;
      /** The talk state's `rev` the device showed (absent: firmware before talk ownership). */
      rev?: number;
      /**
       * How it is linked: who may approve an outside action (connections/approver.ts).
       * `encryptedAndPaired`: a version 3 (Noise) link and a key in the paired devices; never
       * from `--remote-talk`, `--dev`, an unsigned or an unpaired device.
       */
      link: { lan: boolean; proxied: boolean; encryptedAndPaired: boolean; shrimp: boolean };
    } & TalkParty)
  /** The overlay opened listening on the device (#118). */
  | ({ kind: "listen-start" } & TalkParty)
  /** The device sent what was said: `text` is the typed stand-in; none: nothing was said. */
  | ({ kind: "listen-end"; text?: string } & TalkParty);

/** The calm bubble a device gets when it may not talk (`mayTalk`): the overlay closes after it. */
export const TALK_REFUSED = "I can't talk over this link yet.";

/**
 * The calm bubble a device gets when its Yes to an outside action (a connection's tool,
 * loosening its setting) does not count (`mayApproveOutside`): the question stays open on the
 * hub for an answer that counts (`openshrimp say --yes`, a paired shrimp on an encrypted link).
 */
export const OUTSIDE_YES_REFUSED = "I can't take a Yes over this link.";

/**
 * The calm bubble a paired device gets when its Yes to loosening a setting does not count: the
 * owner set it to `device trust <name> off` (every paired device is trusted by default). The
 * question stays open.
 */
export const SHRIMP_YES_REFUSED = "Say Yes on your shrimp.";

/**
 * The calm bubble for an answer to something that changed since the device showed it (its `rev`
 * is stale: talk ownership, #100): the ask stays open, and the device shows it again a moment
 * later (`NOTE_MS`).
 */
export const STALE_REFUSED = "That changed. Look again.";

/**
 * The calm bubble for a Yes without the ask's id and revision (firmware before talk ownership)
 * to an outside action or an app's connection call: such a Yes never counts. The ask stays open.
 */
export const UNNAMED_YES_REFUSED = "Update this shrimp to say Yes here.";

/**
 * A note to one device (`talkNoteTo`) shows at least this long before that device sees the
 * truth again; a longer note its words' time on the device (`noteMs`).
 */
export const NOTE_MS = 2500;

/** Why a shrimp the hub serves fully (or one older than it) may not ask for the hub's firmware:
 * the owner's Yes to going back exists only on the lifeline of a shrimp newer than its hub. */
export const ONLY_NEWER = REFUSED.onlyNewer;

/**
 * How long a note to one device stays: the device's time for an error with these words
 * (`errorMs`: the rise, then its words' time, at least 3 s; the review of round 8: 2.5 s cut the
 * bar of "Update this shrimp to say Yes here." short).
 */
export function noteMs(text: string): number {
  return Math.max(NOTE_MS, errorMs(text));
}

/** One connection to a device (a WebSocket now, a GATT link later). */
export interface DeviceLink {
  send(text: string): void;
  /**
   * One binary frame to the device, sealed as the link's binary kind: the encrypted link only
   * (version 3). Firmware image chunks travel nowhere else (ADR 0015).
   */
  sendBinary?(bytes: Uint8Array): void;
  close(code: number, reason: string): void;
  /** Where it connects from, for the log. */
  remote?: string;
  /** It came in on the LAN listener (`--lan`): only signed, paired devices get in. */
  lan?: boolean;
  /**
   * It came in on the loopback listener under an `--allow-host` name (through a reverse proxy
   * such as `tailscale serve`), not a loopback name: someone on that network, not this machine.
   */
  proxied?: boolean;
  /**
   * Protocol version 3: the link is encrypted (`secure-link.ts` did the Noise handshake), and
   * `hash` is its handshake hash, which the `hello` signs instead of a challenge's nonce. Absent:
   * the clear-text version 2 link (today's released firmware), which starts with a challenge.
   */
  secure?: { hash: Uint8Array; speaker?: true; rowEdits?: true; networks?: true };
  /** It came in on the tailnet listener (tailnet.ts; `lan` is set too, with all its rules). */
  tailnet?: boolean;
  /**
   * A tool on this machine that showed the hub's local key on the loopback listener (the say
   * key, `openshrimp voice say`): an unsigned device that gets in without `--dev`.
   */
  localTool?: boolean;
}

/** Firmware updates over the air (ADR 0015): what the hub core tells `update/updates.ts`. */
export interface UpdateHooks {
  connected(peer: UpdatePeer): void;
  disconnected(connection: number): void;
  state(connection: number, m: UpdateState): void;
  /** A shrimp's answer about this hub's firmware key (update/trust.ts). */
  firmwareTrust(connection: number, m: FirmwareTrust): void;
  /**
   * The firmware this hub can offer the shrimp with device key `deviceKey` on the lifeline, one
   * per board (none: empty): only what that shrimp will take (an image signed by this hub's
   * firmware key only when it trusts that key, as the hub knows it; release firmware always).
   */
  lifelineImages?(deviceKey: string): LifelineImage[];
  /**
   * A shrimp asks for the hub's firmware after the owner's Yes on its panel (`update-request`).
   * Null: offered; else why not, in a few words for its screen (the log has the rest).
   */
  request?(connection: number, m: UpdateRequest): string | null;
}

/** What the transport calls on the hub for a connection. */
export interface DeviceHandle {
  /** A text frame (JSON), or a binary frame (audio, epic #102). */
  receive(data: string | Uint8Array): void;
  /**
   * The socket closed. `how`: what the transport knows of it (the WebSocket's close code; 1006:
   * no close frame, the TCP connection just ended), for the log.
   */
  closed(how?: string): void;
}

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

/** How a wait for an answer ended. */
export type Outcome =
  | {
      kind: "chosen";
      value: string;
      label: string;
      by: DeviceIdentity;
      /** The device's connection (`talkErrorTo`), and whether its link is encrypted and paired
       *  (connections/approver.ts: may it approve an outside action). */
      connection?: number;
      encryptedAndPaired?: boolean;
      /** The owner's phone answered (ADR 0014, `chooseAsOwner`); `by.name` is its name. */
      phone?: true;
      /**
       * The widget's `rev` the device answered (it matched: a stale one is refused before it
       * gets here). Absent: firmware before talk ownership; such a Yes never approves an app's
       * connection call (apps/mcp.ts).
       */
      rev?: number;
    }
  | { kind: "timeout" }
  | { kind: "dismissed" }
  | { kind: "aborted" };

/**
 * Who made a widget, as a plain string (ADR 0006):
 *
 *   token:<name>  an MCP client, by its token's name (`token:claude-code`)
 *   agents        the agents API (every agent widget, whichever token reported it)
 *   app:<id>      an app on the hub (ADR 0007; the apps runtime, apps/runtime.ts)
 *   brain         the hub's own brain over MCP (ADR 0012, brain/index.ts)
 *   hub           the hub itself (the default for code that names no owner)
 *
 * Owners are hub state: they are never sent to devices.
 */
export type Owner = string;

/** Who asks to change a widget: its owner string and whether it holds the compose grant. */
export interface Actor {
  owner: Owner;
  compose: boolean;
}

/** The owner of an MCP client's widgets. */
export const tokenOwner = (name: string): Owner => `token:${name}`;

/** `update` and `dismiss` work for the widget's owner and for any actor with the compose grant. */
/**
 * Whether a device may say sentences to the brain and answer its approvals (a Yes can run a
 * command as the hub's user):
 *
 * - devices **on this machine** may: the loopback listener under a loopback name (the simulator
 *   in a local browser, a board on USB later);
 * - a device on an **encrypted link that is paired** may, wherever it is (protocol version 3: the
 *   hub's key authenticated the channel, the device's signature over its handshake hash names a
 *   key in `devices.json`, and nobody in between can read or inject a "yes");
 * - everyone else only with `remoteTalk` (`serve --remote-talk`): a device on the clear-text LAN
 *   link (version 2: whoever gets between the board and the hub could inject a "yes"), and an
 *   unpaired device behind an `--allow-host` proxy (anyone who can reach that name).
 */
export function mayTalk(
  link: Pick<DeviceLink, "lan" | "proxied" | "secure">,
  remoteTalk: boolean,
  paired: boolean,
): boolean {
  return remoteTalk || (!link.lan && !link.proxied) || (link.secure !== undefined && paired);
}

export function mayChange(owner: Owner, by: Actor): boolean {
  return by.compose || by.owner === owner;
}

/**
 * Something that happened to a widget, for whoever owns it (the apps runtime): a device event
 * on it, or the widget leaving the screen (dismissed by anyone, or let go by the OS). A device
 * `dismiss` is followed by `gone`.
 */
export type WidgetEvent = { id: string; owner: Owner } & (
  | {
      kind: "choose";
      element: string;
      value: string;
      label: string;
      /** The device's link is encrypted and paired (an app's tool that asks, #139). */
      encryptedAndPaired?: boolean;
      device?: string;
      /** Who answered, by name (a paired shrimp's or the phone's); absent: an unpaired device. */
      name?: string;
      /** The owner's phone answered, not a device (ADR 0014). */
      phone?: true;
      /** The widget's `rev` the device answered (absent: firmware before talk ownership). */
      rev?: number;
    }
  | { kind: "toggle"; element: string; value: boolean }
  | { kind: "dismiss" }
  /**
   * About to go to the shelf (ADR 0017), told before it goes: the owner may reshape it first
   * (the agents' grid drops its finished agents). It stays live; apps hear nothing of it.
   */
  | { kind: "hidden" }
  | { kind: "gone" }
);

/**
 * Where a live widget is (ADR 0017): on screen, on the shelf (put away while alive), or waiting
 * for room (more than six).
 */
export type Where = "screen" | "shelf" | "waiting";

/** What `putAway` did, per widget id. */
export interface PutAwayResult {
  /** Finished: gone for good. */
  dismissed: string[];
  /** The caller's own open questions, named by id: withdrawn (gone, unanswered). */
  withdrawn: string[];
  /** Alive: on the shelf now (also those that were there already). */
  hidden: string[];
  /** Open questions: never put away. */
  spared: string[];
  /** Not live (already gone, or never shown). */
  missing: string[];
  /** Not the caller's to change. */
  refused: { id: string; error: string }[];
}

/** What the `list` tool reads: the live widgets and the current scene. */
export interface Snapshot {
  scene: Scene;
  /** Live widgets in stack order. */
  widgets: {
    id: string;
    owner: Owner;
    spec: WidgetSpec;
    state: Record<string, unknown>;
    /** A notice the OS has let go quiet (drawn calm). */
    quiet: boolean;
    where: Where;
  }[];
}

/**
 * A live widget. The store is an in-memory map for now; everything in here is plain JSON except
 * the timer, so persisting it later is a matter of saving `id`, `spec`, `state`, `rev`, `owner`.
 */
interface Live {
  id: string;
  spec: WidgetSpec;
  state: Record<string, unknown>;
  /** For paired encrypted screens only. The ordinary spec and state are safe to publish. */
  privateView?: {
    spec: WidgetSpec;
    state: Record<string, unknown>;
    rows?: { drawing: string; set: SetRow };
  };
  /** Bumped when the shape changes (a new `define`); value changes go out as patches. */
  rev: number;
  shape: string;
  owner: Owner;
  lastFlush: number;
  timer: (() => void) | null;
  /** Shown as a settled notice (`show`'s `quiet`): calm at once, at the bottom of the order. */
  settled: boolean;
  /**
   * What putting it away does whatever its status (ADR 0017): `finished`, over from the start
   * (`show`'s `finished`: an app's preview), is dismissed; `alive` (`show`'s `alive`: the agents'
   * grid while an agent in it is not finished) is hidden. Absent: by its status (`putAwayAs`).
   */
  life?: "finished" | "alive";
}

/** Only the private producer can attach a writer, closed over the exact rows it drew. */
export type SetRow = (widget: string, row: number, done: boolean) => NonNullable<Ack["rowResult"]>;

interface Session {
  /** A short number for the log, so "connected" and "disconnected" lines can be paired. */
  id: number;
  link: DeviceLink;
  hello: Hello | null;
  grids: GridBatch | null;
  /**
   * The lifeline (ADR 0015, section 5; packages/protocol `lifeline.ts`): the device said `hello`
   * in a protocol version this hub does not serve fully. Signed in, but only the update messages
   * travel; `hello` stays null, so nothing of the widget UI reaches it.
   */
  lifeline: HelloHead | null;
  /** The firmware list of the last `lifeline` message it got (JSON): it hears a new one when its
   * trust of the hub's key changes the list. */
  lifelineSent: string | null;
  support: Support;
  /**
   * A device on catalog version 1 (firmware from before #65): served through the compatibility
   * path (catalog1.ts) with the elements it announced. Null for a device on this hub's catalog.
   */
  catalog1: { elements: readonly string[] | undefined } | null;
  /** What this device holds: per widget the rev and compiled form last sent. */
  sent: Map<
    string,
    { rev: number; compiled: CompiledWidget; privateView: boolean; rowDrawing?: string }
  >;
  rowEdits?: { pairedAt?: string; covered: boolean; offer?: RowOffer };
  /** Its networks can be managed on this link (networks.ts). */
  networks?: LinkNetworks;
  lastScene: string;
  cancelHello: (() => void) | null;
  /** What the sign-in binds to: the challenge's nonce (version 2) or the handshake hash (3). */
  nonce: Uint8Array;
  /**
   * The protocol version this link speaks: 2 (clear text); on the encrypted link the one its
   * `hello` said (N or N−1, or another one on the lifeline).
   */
  version: number;
  /** Who signed in (set with `hello`). */
  who: DeviceIdentity | null;
  /** A failed sign-in is being answered: ignore everything until the link closes. */
  refusing: boolean;
  /** The last `listen-start` streams audio (it had a `format`) and its `listen-end` is due. */
  audio: boolean;
  /** A `listen-start` came and its `listen-end` (or a dismiss) has not yet. */
  listening: boolean;
  /**
   * Audio from this connection was dropped (it may not talk) and that was logged: once per
   * connection, not per frame (a refused board streams ~50 frames a second until it hears
   * `stop`, which would fill the shared refusal log and hide a real refusal behind its summary).
   */
  audioDropNoted: boolean;
  /** The kinds of talk events refused on this connection and logged (once per kind). */
  talkRefusalsNoted: Set<string>;
  /**
   * This connection's last `listen-start` was refused (`stop busy`, another device's exchange):
   * a `dismiss` or `listen-end` that follows closes only this device's view, never someone's
   * running turn (firmware before talk ownership closes such a listen after 8 s of silence).
   */
  refusedListen: boolean;
  /** A note to this device (`talkNoteTo`) waits to show the truth again. */
  cancelNote: (() => void) | null;
  /** The last talk state sent to this device, as the device tells questions apart. */
  talkSent: string;
  /**
   * When a new question was sent to this device (`questionKey` changed), or null: its Yes or
   * No before `QUESTION_TAKES_MS` is refused (the second review of round 8).
   */
  askedAt: number | null;
}

/**
 * A question as the device tells them apart (`shrimp_core::overlay`, the question guard): its
 * id and its words; anything that is no question is "" (the next question is then new).
 */
const questionKey = (t: Talk): string =>
  t.state === "approval" ? JSON.stringify([t.approval ?? null, t.text ?? null]) : "";

/** Who a device is to the talk flow, across its connections (`TalkParty.who`). */
const talkKey = (who: DeviceIdentity): string =>
  who.key ? `key:${who.key}` : `device:${who.device}`;

/** A device's conversation follows its identity across reconnects. */
const seesTalk = (d: Session, localTo: string | null) =>
  localTo === null || (d.who !== null && talkKey(d.who) === localTo);

/** Ask widgets that left whose last `rev` is kept (`Hub.goneRevs`); the oldest go first. */
const GONE_REVS_KEPT = 1024;

/** Whether an element answers an ask (its widget's `rev` changes with every change: `replace`). */
const asks = (spec: WidgetSpec): boolean =>
  Object.values(spec.elements).some((e) => e.type === "Choice" || e.type === "PhoneOption");

type ErrorCode = (typeof ERROR_CODES)[number];

/** Whether talk revision `a` came before `b` (both from this run's counter, which wraps at 2³²). */
export const revBefore = (a: number, b: number): boolean => {
  const ahead = (b - a) >>> 0;
  return ahead !== 0 && ahead < 0x8000_0000;
};

/** Who hears about pairing windows: signed devices on the clear-text version 2 link. */
const wantsPairingNotice = (d: Session): boolean =>
  !d.link.secure && d.version === 2 && d.who?.key != null;

/**
 * The hub's core, transport-free: the widget store, compile, the scene policy (the
 * `@openshrimp/os` reducer, which the hub owns and ticks) and the connected devices.
 *
 * Wave-1 simplification: there is one scene. Every connected device (the simulator in several
 * tabs, a board) gets the same scene, and a button or touch on any of them changes it for all.
 * The profile is `square-240` for everyone. Per-device scenes come with more profiles.
 */
export class Hub {
  readonly version: string;
  private readonly clock: Clock;
  private readonly log: Log;
  private readonly refusals: RefusalLog;
  private readonly widgets = new Map<string, Live>();
  /**
   * The last `rev` of each ask widget that left (at most `GONE_REVS_KEPT`): one shown again
   * under the same id goes on from there instead of starting at 0, so an answer naming the old
   * card's revision never matches the new card (an app's connection-call card reuses its id).
   */
  private readonly goneRevs = new Map<string, number>();
  private readonly devices = new Set<Session>();
  private nextConnection = 1;
  private readonly waiters = new Map<string, Set<(o: Outcome) => void>>();
  private readonly seen = new Map<string, number[]>();
  private readonly listeners = new Set<(e: WidgetEvent) => void>();
  private readonly signedInListeners = new Set<(d: { name: string; firmware: string }) => void>();
  /** A pairing window is open (#132): version 2 devices hear it after `welcome` too. */
  private pairingOpen = false;
  private talk: Talk = { t: "talk", state: "idle" };
  /** Who owns the exchange on show (`TalkParty.who`), or null: nobody (any device may answer). */
  private talkOwner: string | null = null;
  /** Shared announcements can have a hub-picked owner before a device speaks. */
  private talkLocalTo: string | null = null;
  /**
   * The talk state's revision: +1 for every state sent. It starts at a random point per run, so
   * an answer to a state from before a restart is stale here too.
   */
  private talkRevision = Math.floor(Math.random() * 0x4000_0000);
  /** The revision the exchange on show opened at (from idle): earlier ones were other exchanges. */
  private exchangeRevision = 0;
  private talkListener: ((input: TalkInput) => void) | null = null;
  private voiceListener: ((input: VoiceInput) => void) | null = null;
  /** Firmware updates over the air (ADR 0015): who may get one, and what devices answer. */
  private updateHooks: UpdateHooks | null = null;
  private readonly networksRate = new NetworksRate();
  private os: OsState = createState({ profile: "square-240" });
  /**
   * The shelf's widget (`SHELF_WIDGET`, #252) while the shelf is open, as the devices have it:
   * the hidden widgets as a grid (`shelfSpec`). Not one of `widgets`: no tool, owner or list
   * sees it; it is defined before the scene that shows it and forgotten after the one that no
   * longer does.
   */
  private shelfLive: Live | null = null;
  /** Inside `batch` (its depth), and whether an input changed the OS state meanwhile. */
  private batching = 0;
  private batched = false;
  /** The order per owner (order.ts); owners not named keep theirs by arrival. */
  private readonly order: OrderSettings;
  private readonly attention = new AttentionOrder();
  private readonly utcOffset: (ms: number) => number;
  private cancelTick: (() => void) | null = null;
  private readonly signIn: {
    directory: DeviceDirectory;
    lanAllowUnsigned: boolean;
    failDelayMs: number;
    dev: boolean;
  };
  /** Devices on the LAN listener or behind an `--allow-host` proxy may talk too (`--remote-talk`). */
  private readonly remoteTalk: boolean;

  constructor(
    opts: {
      clock?: Clock;
      log?: Log;
      version?: string;
      /** Paired devices and the hub id (default: nobody paired, a random id). */
      devices?: DeviceDirectory;
      /** Temporary (#34, until the pairing task (D4, to be filed)): let unsigned devices in on the LAN listener. */
      lanAllowUnsigned?: boolean;
      /** How long a failed sign-in waits before it is answered (default 1 s). */
      signInFailDelayMs?: number;
      /**
       * `serve --dev`, the development flag (ADR 0010): an unsigned device (version 2) or an
       * unpaired key (version 3) gets in on loopback. Default false: paired devices only.
       */
      dev?: boolean;
      /**
       * Every device may say sentences to the brain and answer its approvals (default false:
       * devices on this machine and paired devices on an encrypted link may; see `mayTalk`).
       */
      remoteTalk?: boolean;
      /** How each owner's widgets are ordered (order.ts); merged over `DEFAULT_ORDER` (the agents by attention, the rest by arrival). */
      order?: OrderSettings;
      /**
       * The local time zone's offset from UTC at a time (minutes east), sent in `welcome` for the
       * device's clock. Default: the process's zone (`TZ`).
       */
      utcOffset?: (ms: number) => number;
    } = {},
  ) {
    this.clock = opts.clock ?? systemClock;
    this.log = opts.log ?? (() => {});
    this.refusals = new RefusalLog(this.log, this.clock);
    this.version = opts.version ?? "0.0.0";
    this.order = { ...DEFAULT_ORDER, ...opts.order };
    this.utcOffset = opts.utcOffset ?? localUtcOffset;
    this.signIn = {
      directory: opts.devices ?? memoryDirectory(),
      lanAllowUnsigned: opts.lanAllowUnsigned ?? false,
      failDelayMs: opts.signInFailDelayMs ?? SIGN_IN_FAIL_DELAY_MS,
      dev: opts.dev ?? false,
    };
    this.remoteTalk = opts.remoteTalk ?? false;
    // Load (or create) the hub id now: a broken `hub.json` fails at start, not at a sign-in.
    void this.signIn.directory.hubId;
  }

  // ---------- widgets ----------

  /**
   * Hear about every device that signs in (its `hello`, or its first message on the lifeline):
   * its name and the firmware it said. Returns an unsubscribe.
   */
  onSignedIn(fn: (d: { name: string; firmware: string }) => void): () => void {
    this.signedInListeners.add(fn);
    return () => this.signedInListeners.delete(fn);
  }

  private signedIn(name: string | null, firmware: string) {
    if (!name) return;
    for (const fn of [...this.signedInListeners]) {
      try {
        fn({ name, firmware });
      } catch (e) {
        this.log(`a sign-in listener failed: ${(e as Error).message}`);
      }
    }
  }

  /** Hear about device events on widgets and widgets leaving the screen. Returns an unsubscribe. */
  onWidgetEvent(fn: (e: WidgetEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: WidgetEvent) {
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch (err) {
        this.log(`widget event ${e.kind} on ${e.id}: ${(err as Error).message}`);
      }
    }
  }

  /** Ids of the live widgets, in stack order. */
  ids(): string[] {
    return this.os.widgets.map((w) => w.id);
  }

  has(id: string): boolean {
    return this.widgets.has(id);
  }

  /** The spec, state and owner of a widget (a copy). */
  get(
    id: string,
  ): { spec: WidgetSpec; state: Record<string, unknown>; rev: number; owner: Owner } | null {
    const w = this.widgets.get(id);
    return w ? structuredClone({ spec: w.spec, state: w.state, rev: w.rev, owner: w.owner }) : null;
  }

  /** The widget the screen shows full screen (the focus layout), or null. */
  fullScreen(): string | null {
    const scene = sceneOf(this.os);
    return scene.layout === "focus" ? (scene.panes[0]?.widget ?? null) : null;
  }

  /** The live widgets and the current scene (copies), for the `list` tool. */
  snapshot(): Snapshot {
    const quiet = new Set(this.os.widgets.filter((w) => w.quiet).map((w) => w.id));
    const widgets: Snapshot["widgets"] = [];
    for (const id of this.ids()) {
      const w = this.widgets.get(id);
      if (w)
        widgets.push(
          structuredClone({
            id,
            owner: w.owner,
            spec: w.spec,
            state: w.state,
            quiet: quiet.has(id),
            where: this.where(id)!,
          }),
        );
    }
    return { scene: sceneOf(this.os), widgets };
  }

  /**
   * Show a widget: validate, store, send its `define` to every device and add it to the scene.
   * With an `id` that is live, it replaces that widget instead (the same as `update`, with the
   * same owner rule); the widget keeps its owner. One that was dismissed but is still held a
   * moment after its answer stays. `since` (a new widget only): when its status began, if before
   * now (a widget put back after a restart: a notice keeps its age). `quiet`: a notice that is
   * settled from the start (an answered ask): drawn and ranked calm at once, never news, still
   * dismissible on the device; the hub's own widgets only (the agents), not a tool's. `news`
   * (replacing only): whether the change is news (a notice starts its five minutes again, a quiet
   * one wakes); by default any other spec is. The agents' grid says it itself (agents.ts: only a
   * newly finished agent is news), so a working agent's new headline does not wake its notice.
   */
  show(
    input: unknown,
    opts: {
      id?: string;
      owner?: Owner;
      compose?: boolean;
      since?: number;
      quiet?: boolean;
      news?: boolean;
      finished?: boolean;
      alive?: boolean;
    } = {},
  ): Result<{ id: string; warnings: string }> {
    const life = opts.finished ? "finished" : opts.alive ? "alive" : undefined;
    const owner = opts.owner ?? "hub";
    const live = opts.id !== undefined ? this.widgets.get(opts.id) : undefined;
    if (live) {
      const denied = this.denied(live, { owner, compose: opts.compose ?? false });
      if (denied) return denied;
    }
    if (opts.id?.startsWith("os:"))
      return {
        ok: false,
        error: `"${opts.id}": ids starting "os:" are the hub's own (the shelf).`,
      };
    const checked = this.check(input, undefined);
    if (!checked.ok) return checked;
    const id = opts.id ?? this.newId();
    if (this.widgets.has(id)) {
      const quiet = opts.quiet === true;
      // Dismissed but still held for its got-it beat: shown again, it stays (an `add` calls the
      // dismissal off; an `update` alone would let it go at the end of the beat). It is asked
      // again, even with the same spec: a new `rev` (a device drops the answered look of the
      // old one) and news (it wants attention again).
      const held = this.os.widgets.some((x) => x.id === id && x.leaving !== undefined);
      const existing = this.widgets.get(id)!;
      if (life) existing.life = life;
      else delete existing.life;
      const r = this.replace(existing, checked.spec, checked.state, quiet, held || opts.news, held);
      if (r.ok && held) {
        const root = rootProps(checked.spec);
        this.input({
          type: "add",
          widget: id,
          status: root.status,
          surface: osSurface(checked.spec),
          ...(quiet ? { quiet } : {}),
        });
      }
      return r.ok ? { ok: true, id, warnings: checked.warnings } : r;
    }
    this.add(
      {
        id,
        spec: checked.spec,
        state: checked.state,
        owner,
        settled: opts.quiet === true,
        ...(life ? { life } : {}),
      },
      opts.since,
    );
    return { ok: true, id, warnings: checked.warnings };
  }

  /**
   * Internal producer only. Supply a complete drawing each time. An id refreshes an existing
   * private widget, never creates one or resurrects a dismissal. No values in errors or warnings.
   */
  showPrivate(
    input: unknown,
    id?: string,
    { beforePublish, setRow }: { beforePublish?: () => void; setRow?: SetRow } = {},
  ): Result<{ id: string }> {
    const w = id === undefined ? undefined : this.widgets.get(id);
    if (id !== undefined && !w?.privateView) return { ok: false, error: "No such private widget." };
    const checked = this.check(input, undefined);
    if (!checked.ok) return { ok: false, error: "Invalid private widget." };
    const { spec, state } = checked;
    const { status, surface } = rootProps(spec);
    if (
      status === "needs-you" ||
      Object.values(spec.elements).some(
        (e) => e.type !== "Widget" && (e.type === "Entities" || INTERACTIVE.includes(e.type)),
      )
    )
      return { ok: false, error: "Private widgets are display only." };

    // Only the layout inputs are shared. Even element keys, the byline and the seed can carry
    // private data. Build the public view from scratch before any flush or scene change.
    const placeholder: WidgetSpec = {
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status, ...(surface ? { surface } : {}) },
          children: ["headline", "label"],
        },
        headline: { type: "Headline", props: { text: "Paired only" } },
        label: { type: "Label", props: { text: "Private widget" } },
      },
    };
    const view = {
      spec,
      state: structuredClone(state),
      rows: setRow && { drawing: randomBytes(16).toString("hex"), set: setRow },
    };
    // Commit the binding after validation and before any receiver can see the drawing.
    beforePublish?.();
    if (w?.privateView) {
      const renew =
        shapeOf(spec) !== shapeOf(w.privateView.spec) || !!w.privateView.rows !== !!setRow;
      const news = JSON.stringify(spec) !== JSON.stringify(w.privateView.spec);
      w.privateView = view;
      this.replace(w, placeholder, {}, false, news, renew);
      // Revoke the old offer even if the replacement patch is still rate-limited.
      if (setRow && w.timer) this.sendScene();
      return { ok: true, id: w.id };
    }
    const fresh = this.newId(16);
    this.add({
      id: fresh,
      spec: placeholder,
      state: {},
      owner: "hub",
      settled: false,
      privateView: view,
    });
    return { ok: true, id: fresh };
  }

  private add(
    widget: Pick<Live, "id" | "spec" | "state" | "owner" | "settled" | "life" | "privateView">,
    since?: number,
  ) {
    const { id, spec, settled } = widget;
    const w: Live = {
      ...widget,
      rev: this.reviveRev(id),
      shape: shapeOf(spec),
      lastFlush: -Infinity,
      timer: null,
    };
    this.widgets.set(id, w);
    this.flush(w);
    const root = rootProps(spec);
    this.input({
      type: "add",
      widget: id,
      status: root.status,
      surface: osSurface(spec),
      ...(since !== undefined ? { since } : {}),
      ...(settled ? { quiet: true } : {}),
    });
  }

  /**
   * Change a widget: a new spec (its `state` merges into the current one), new state values
   * (top-level keys replace), or both. Value-only changes go out as rate-limited patches.
   * With `by`, only the widget's owner or an actor with the compose grant may change it; without,
   * the caller is the hub itself.
   */
  update(
    id: string,
    change: { widget?: unknown; state?: Record<string, unknown> },
    by?: Actor,
  ): Result<{ warnings: string }> {
    const w = this.widgets.get(id);
    if (!w)
      return {
        ok: false,
        error: `No widget "${id}" is live (it may have been dismissed); show it again.`,
      };
    const denied = by && this.denied(w, by);
    if (denied) return denied;
    if (w.privateView)
      return { ok: false, error: "Only the private producer can update this widget." };
    const seed = (change.widget as { state?: Record<string, unknown> } | undefined)?.state;
    const checked = this.check(change.widget ?? w.spec, { ...w.state, ...seed, ...change.state });
    if (!checked.ok) return checked;
    const r = this.replace(w, checked.spec, checked.state);
    return r.ok ? { ok: true, warnings: checked.warnings } : r;
  }

  /**
   * Take a widget off the screen for good. With `by`, only its owner or an actor with the
   * compose grant may; without, the caller is the hub itself.
   */
  dismiss(id: string, by?: Actor): Result<object> {
    const w = this.widgets.get(id);
    if (!w) return { ok: false, error: `No widget "${id}" is on the screen (already dismissed?).` };
    const denied = by && this.denied(w, by);
    if (denied) return denied;
    this.input({ type: "dismiss", widget: id });
    return { ok: true };
  }

  /** Where a live widget is (ADR 0017), or null if it is not live. */
  where(id: string): Where | null {
    const e = this.os.widgets.find((w) => w.id === id);
    if (!e) return null;
    return e.hidden !== undefined ? "shelf" : onScreen(e) ? "screen" : "waiting";
  }

  /**
   * Put widgets away (ADR 0017): the OS dismisses a finished one (gone for good), hides one that
   * is alive (the shelf; its job runs on, its owner hears `hidden` and nothing else) and spares
   * an open question. With `by`, only its owner or an actor with the compose grant may; without,
   * the caller is the hub itself. `named`: the caller named these ids (not a sweep): its own open
   * questions among them are withdrawn. A widget already on the shelf counts as hidden.
   * `onDevice`: the person on a device asked (the tile Clear, #255): a dismissed widget's owner
   * hears `dismiss` first, as for the device's own dismissal. All of it is one change of the
   * screen: one scene at the end (`batch`).
   */
  putAway(
    ids: string[],
    by?: Actor,
    opts: { named?: boolean; onDevice?: boolean } = {},
  ): PutAwayResult {
    return this.batch(() => this.putAwayEach(ids, by, opts));
  }

  private putAwayEach(
    ids: string[],
    by: Actor | undefined,
    opts: { named?: boolean; onDevice?: boolean },
  ): PutAwayResult {
    const out: PutAwayResult = {
      dismissed: [],
      withdrawn: [],
      hidden: [],
      spared: [],
      missing: [],
      refused: [],
    };
    for (const id of new Set(ids)) {
      const w = this.widgets.get(id);
      if (!w || !this.os.widgets.some((x) => x.id === id)) {
        out.missing.push(id);
        continue;
      }
      const denied = by && this.denied(w, by, "visibility");
      if (denied) {
        out.refused.push({ id, error: denied.error });
        continue;
      }
      const withdraw = opts.named === true && by !== undefined && by.owner === w.owner;
      // The person on the device (Clear): a dismissal is theirs, as a device's own `dismiss` is,
      // so its owner hears `dismiss` (then `gone`); a hide is told as always (`hidden`).
      if (opts.onDevice && this.putAwayOf(id) === "dismiss")
        this.emit({ kind: "dismiss", id, owner: w.owner });
      const did = this.putAwayOne(w, withdraw);
      (did === "dismiss"
        ? out.dismissed
        : did === "withdraw"
          ? out.withdrawn
          : did === "hide"
            ? out.hidden
            : out.spared
      ).push(id);
    }
    return out;
  }

  /**
   * The widgets a sweep puts away (`put_away` with `all`, and the control centre's tile "Clear",
   * #255): every live widget, narrowed by the catalog's kind (default app) and by what putting it
   * away would do (`putAwayOf`: finished is dismissed, alive is hidden). Open questions are in it
   * and spared by `putAway`, so its answer can say so.
   */
  sweep(filter: { only?: "finished" | "alive"; kind?: string } = {}, by?: Actor): string[] {
    const { only, kind } = filter;
    return this.snapshot()
      .widgets.filter((w) => {
        // The assistant can put away its timers by kind. A compose token cannot probe their kind.
        if (kind) {
          const privateView =
            by?.owner === BRAIN_OWNER && by.compose && this.widgets.get(w.id)?.privateView;
          if ((rootProps(privateView ? privateView.spec : w.spec).kind ?? "app") !== kind)
            return false;
        }
        const as = this.putAwayOf(w.id);
        if (only === "finished" && as !== "dismiss") return false;
        if (only === "alive" && as !== "hide") return false;
        return true;
      })
      .map((w) => w.id);
  }

  /**
   * What putting a live widget away does, decided by the hub (ADR 0017): already on the shelf,
   * hidden; an open question spared; else `life` if the owner set it, else the OS's rule
   * (`putAwayAs`: a notice is dismissed, the rest hidden). The selection filters use it too.
   */
  putAwayOf(id: string): PutAway | null {
    const w = this.widgets.get(id);
    const entry = this.os.widgets.find((x) => x.id === id);
    return w && entry ? this.putAwayAs(w, entry) : null;
  }

  private putAwayAs(w: Live, entry: WidgetEntry): PutAway {
    if (entry.hidden !== undefined) return "hide";
    if (entry.status === "needs-you") return "spare";
    if (w.life === "finished") return "dismiss";
    if (w.life === "alive") return "hide";
    return putAwayAs(entry);
  }

  /**
   * Put one widget away and say what happened. `withdraw`: an open question goes (its owner
   * named it). A hide tells the owner first (`hidden`), so it can reshape the widget; then the
   * OS's rule decides on the widget as it is (a notice still is one: dismissed).
   */
  private putAwayOne(w: Live, withdraw = false): PutAway | "withdraw" {
    const entry = this.os.widgets.find((x) => x.id === w.id);
    if (!entry) {
      this.input({ type: "dismiss", widget: w.id });
      return "dismiss";
    }
    const as = this.putAwayAs(w, entry);
    if (as === "spare" && withdraw) {
      this.input({ type: "dismiss", widget: w.id });
      return "withdraw";
    }
    if (as === "spare") return "spare";
    if (as === "dismiss") {
      this.input({ type: "dismiss", widget: w.id });
      return "dismiss";
    }
    if (entry.hidden !== undefined) return "hide";
    this.emit({ kind: "hidden", id: w.id, owner: w.owner });
    const now = this.os.widgets.find((x) => x.id === w.id);
    if (!now || !this.widgets.has(w.id)) return "dismiss";
    const by = putAwayAs(now);
    if (by === "spare") return "spare";
    this.input({ type: by === "dismiss" ? "dismiss" : "put-away", widget: w.id });
    return by;
  }

  /**
   * Bring a widget back from the shelf (or from waiting for room) on purpose: full screen
   * (ADR 0017). Same owner rule as `putAway`. `now`: where it is after (`waiting` when the screen
   * holds only questions and news, which never give up their place).
   */
  bringBack(id: string, by?: Actor): Result<{ was: Where; now: Where }> {
    const w = this.widgets.get(id);
    const was = this.where(id);
    if (!w || !was) return { ok: false, error: `No widget "${id}" is live; show it again.` };
    const denied = by && this.denied(w, by, "visibility");
    if (denied) return denied;
    this.input({ type: "bring-back", widget: id });
    return { ok: true, was, now: this.where(id) ?? was };
  }

  /** The refusal when `by` may not change `w`, else null. */
  private denied(
    w: Live,
    by: Actor,
    action: "change" | "visibility" = "change",
  ): { ok: false; error: string } | null {
    if (w.privateView) {
      if (action === "visibility" && by.owner === BRAIN_OWNER && by.compose) return null;
      return { ok: false, error: `Widget "${w.id}" is managed by the hub.` };
    }
    if (mayChange(w.owner, by)) return null;
    return {
      ok: false,
      error: `Widget "${w.id}" belongs to ${w.owner}; only its owner or a token with the compose grant may change it.`,
    };
  }

  /**
   * Wait for the user to answer a widget's Choice. Resolves with the option chosen on a device,
   * or `timeout`, `dismissed` (the widget went away) or `aborted` (the caller gave up).
   */
  waitForChoice(id: string, timeoutMs: number, signal?: AbortSignal): Promise<Outcome> {
    if (!this.widgets.has(id)) return Promise.resolve({ kind: "dismissed" });
    return new Promise((resolve) => {
      let done = false;
      const finish = (o: Outcome) => {
        if (done) return;
        done = true;
        cancel();
        signal?.removeEventListener("abort", onAbort);
        this.waiters.get(id)?.delete(finish);
        resolve(o);
      };
      const onAbort = () => finish({ kind: "aborted" });
      const cancel = this.clock.later(timeoutMs, () => finish({ kind: "timeout" }));
      if (signal?.aborted) return finish({ kind: "aborted" });
      signal?.addEventListener("abort", onAbort);
      let set = this.waiters.get(id);
      if (!set) this.waiters.set(id, (set = new Set()));
      set.add(finish);
    });
  }

  private newId(bytes = 4): string {
    let id: string;
    do id = `w-${randomBytes(bytes).toString("hex")}`;
    while (this.widgets.has(id));
    return id;
  }

  /** Validate a spec (with `state` overriding its own seed) the way a model needs it. */
  private check(
    input: unknown,
    state: Record<string, unknown> | undefined,
  ): Result<{ spec: WidgetSpec; state: Record<string, unknown>; warnings: string }> {
    const candidate =
      state && typeof input === "object" && input !== null
        ? { ...input, state: { ...(input as { state?: object }).state, ...state } }
        : input;
    const r = validateWidget(candidate);
    const warnings = formatIssues(r.issues.filter((i) => i.severity === "warning"));
    if (!r.ok || !r.widget)
      return { ok: false, error: formatIssues(r.issues.filter((i) => i.severity === "error")) };
    const { state: seed, ...spec } = r.widget;
    const merged = (seed ?? {}) as Record<string, unknown>;
    const missing = missingBindings(spec as WidgetSpec, merged);
    if (missing.length) return { ok: false, error: missing.join("\n") };
    return { ok: true, spec: spec as WidgetSpec, state: merged, warnings };
  }

  private replace(
    w: Live,
    spec: WidgetSpec,
    state: Record<string, unknown>,
    quiet = false,
    isNews?: boolean,
    renew = false,
  ): Result<object> {
    const shape = shapeOf(spec);
    const structural = shape !== w.shape;
    // A different widget (not just new state values) is news: a notice starts its five minutes
    // again. Unless the caller says (`show`'s `news`).
    const news = isNews ?? JSON.stringify(spec) !== JSON.stringify(w.spec);
    // An ask's widget gets a new `rev` with every change (a define, not a patch), so a `choose`
    // that names the rev it answered tells a late answer from one to what shows now (#100).
    const renewed =
      renew ||
      structural ||
      (asks(spec) && JSON.stringify([spec, state]) !== JSON.stringify([w.spec, w.state]));
    if (renewed) w.rev++;
    w.spec = spec;
    w.state = state;
    w.shape = shape;
    if (renewed) this.flush(w);
    else this.schedule(w);
    const root = rootProps(spec);
    w.settled = quiet && root.status === "notice";
    this.input({
      type: "update",
      widget: w.id,
      status: root.status,
      surface: osSurface(spec),
      news,
      ...(quiet ? { quiet } : {}),
    });
    return { ok: true };
  }

  // ---------- sending ----------

  /** A value change: flush now if the widget's last flush is old enough, else once it is. */
  private schedule(w: Live) {
    if (w.timer) return;
    const wait = w.lastFlush + PATCH_INTERVAL_MS - this.clock.now();
    if (wait <= 0) this.flush(w);
    else
      w.timer = this.clock.later(wait, () => {
        w.timer = null;
        this.flush(w);
      });
  }

  /**
   * Bring every device up to date with this widget (a define or a patch each). Only a flush
   * that sent something starts the next interval.
   */
  private flush(w: Live) {
    if (w === this.shelfLive) return this.showShelf();
    w.timer?.();
    w.timer = null;
    let sent = false;
    for (const d of this.devices) if (d.hello && this.sendWidget(d, w)) sent = true;
    if (sent) w.lastFlush = this.clock.now();
    if (w.privateView?.rows) this.sendScene();
    // A hidden widget's new values: the open shelf shows them (a patch only if its item changed).
    if (this.os.widgets.some((x) => x.id === w.id && x.hidden !== undefined)) this.updateShelf();
  }

  /** Send what this device lacks of the widget; false when it was up to date. */
  private sendWidget(d: Session, w: Live): boolean {
    // Check here, including on a delayed flush or fresh hello. The device-store watch can
    // arrive after a removal. Diff only against what this connection actually received.
    const view = w.privateView && this.privateScreen(d) ? w.privateView : w;
    const v2 = compile(view.spec, view.state, d.support);
    const compiled = d.catalog1 ? toCatalog1(v2, d.catalog1.elements) : v2;
    const privateView = view !== w;
    let sent = d.sent.get(w.id);
    // Pairing can change independently of the drawing revision. Receivers ignore a
    // repeated define until they forget the old one. Never patch across that boundary.
    if (sent && sent.privateView !== privateView) {
      this.send(d, { t: "forget", id: w.id });
      sent = undefined;
    }
    const list =
      privateView && d.rowEdits && w.privateView?.rows
        ? compiled.elements.find((e) => e.type === "List" && e.key === "list")
        : undefined;
    const rowDrawing = list ? w.privateView?.rows?.drawing : undefined;
    d.sent.set(w.id, { rev: w.rev, compiled, privateView, rowDrawing });
    const previous = sent?.rev === w.rev ? sent.compiled : null;
    if (sent && d.grids) {
      const change = gridChange(w.id, sent.rev, sent.compiled, compiled, w.rev);
      if (change) {
        if (
          !change.upsert.length &&
          !change.order &&
          change.name === undefined &&
          change.count === undefined
        )
          return false;
        d.grids.add(change);
        // Never leave private shelf lines queued across a pairing change.
        if (privateView) d.grids.flush();
        return true;
      }
    }
    const set = previous && diff(previous, compiled);
    if (set === null) this.send(d, { t: "define", id: w.id, rev: w.rev, rowDrawing, ...compiled });
    else {
      // Two changes can coalesce back to identical values. Still send the new drawing
      // with its complete rows so the receiver can bind the next offer atomically.
      if (list && rowDrawing !== sent?.rowDrawing) set[list.key] = list.props;
      if (!Object.keys(set).length) return false;
      this.send(d, { t: "patch", id: w.id, rev: w.rev, rowDrawing, set: set as never });
    }
    return true;
  }

  /** The current private drawing must also be the one sent on this connection. */
  private rowTarget(d: Session, scene: Scene) {
    const id = scene.panes[0]?.widget;
    if (
      !d.rowEdits ||
      d.refusing ||
      d.rowEdits.covered ||
      !id ||
      scene.layout !== "focus" ||
      scene.peek
    )
      return;
    const widget = this.widgets.get(id);
    const sent = d.sent.get(id);
    const rows = widget?.privateView?.rows;
    if (!rows || rows.drawing !== sent?.rowDrawing || widget.rev !== sent.rev) return;
    const paired = d.who?.key && this.signIn.directory.lookup(d.who.key);
    if (!paired || paired.phone || paired.pairedAt !== d.rowEdits.pairedAt) return;
    return { id, ...rows };
  }

  private sendScene(only?: Session) {
    const scene = sceneOf(this.os);
    const plain = encode({ t: "scene", scene });
    for (const d of only ? [only] : this.devices) {
      if (!d.hello) continue;
      let text = plain;
      if (d.rowEdits) {
        const target = this.rowTarget(d, scene);
        if (!target) d.rowEdits.offer = undefined;
        else {
          if (d.rowEdits.offer?.drawing !== target.drawing)
            d.rowEdits.offer = { drawing: target.drawing, offer: randomBytes(16).toString("hex") };
          text = encode({ t: "scene", scene, rowOffer: d.rowEdits.offer });
        }
      }
      if (d.lastScene !== text) {
        d.grids?.flush();
        d.lastScene = text;
        d.link.send(text);
      }
    }
  }

  private send(d: Session, message: HubMessage) {
    if (message.t === "talk") {
      // A new question on this device: its answers count only once a person could have read it.
      const key = questionKey(message);
      if (key && key !== d.talkSent) d.askedAt = this.clock.now();
      if (!key) d.askedAt = null;
      d.talkSent = key;
    }
    d.grids?.flush();
    d.link.send(encode(message));
    if (message.t === "talk" && d.rowEdits) {
      d.rowEdits.covered = message.state !== "idle";
      this.sendScene(d);
    }
  }

  // ---------- the talk overlay ----------

  /**
   * Device conversations show only on their owner. A hub-picked owner controls a
   * shared announcement until a device takes the exchange. Widgets stay shared.
   */
  setTalk(talk: Talk, owner: string | null = null, picked = false) {
    if (talk.state === "idle") owner = null;
    const localTo = picked ? null : owner;
    const previous = this.talk;
    const previousLocalTo = this.talkLocalTo;
    if (
      owner === this.talkOwner &&
      localTo === previousLocalTo &&
      encode(talk) === encode(previous)
    )
      return;
    this.talkRevision = (this.talkRevision + 1) % 0x1_0000_0000;
    if (this.talk.state === "idle" && talk.state !== "idle")
      this.exchangeRevision = this.talkRevision;
    this.talk = talk;
    this.talkOwner = owner;
    this.talkLocalTo = localTo;
    for (const d of this.devices) {
      if (!d.hello) continue;
      // Clear a shared bubble when a device takes it. Otherwise leave unrelated
      // screens (including a busy note with its own timer) entirely alone.
      const had = previous.state !== "idle" && seesTalk(d, previousLocalTo);
      const has = talk.state !== "idle" && seesTalk(d, localTo);
      if (!had && !has) continue;
      d.cancelNote?.();
      d.cancelNote = null;
      this.send(d, this.talkFor(d));
    }
  }

  /**
   * The talk state for one device: whether it owns the exchange (`mine`) and the revision (`rev`).
   * Both additive: firmware before talk ownership ignores them.
   */
  private talkFor(d: Session): Talk {
    if (!seesTalk(d, this.talkLocalTo))
      return { t: "talk", state: "idle", mine: false, rev: this.talkRevision };
    const mine = this.talkOwner !== null && d.who !== null && talkKey(d.who) === this.talkOwner;
    return { ...this.talk, mine, rev: this.talkRevision };
  }

  /** The talk state devices have now (without the per-device `mine` and `rev`). */
  talkState(): Talk {
    return this.talk;
  }

  /** The talk state's revision now, and the one the exchange on show opened at. */
  talkRev(): { now: number; exchange: number } {
    return { now: this.talkRevision, exchange: this.exchangeRevision };
  }

  /** Who owns the exchange on show (`TalkParty.who`), or null. */
  talkOwnerNow(): string | null {
    return this.talkOwner;
  }

  /** Whether a device (`TalkParty.who`) is connected now. */
  talkPartyConnected(who: string): boolean {
    for (const d of this.devices) if (d.hello && d.who && talkKey(d.who) === who) return true;
    return false;
  }

  /**
   * The first trusted board connected (by connection order): paired, on the encrypted link,
   * trusted (`device trust`) and not a simulator (its firmware does not start with `lab`,
   * devices.ts `isSimulator`). The owner of an exchange the brain opens by itself when no device
   * spoke lately (talk.ts `pickOwner`).
   */
  firstTrustedBoard(): string | null {
    for (const d of this.devices)
      if (
        d.hello &&
        !isSimulator(d.hello) &&
        d.who?.key &&
        d.who.name !== null &&
        d.link.secure !== undefined &&
        this.signIn.directory.lookup(d.who.key)?.trusted === true
      )
        return talkKey(d.who);
    return null;
  }

  /** A voice reply stays on the paired, encrypted connection that sent the audio.
   * Check on every write so disconnect, replacement and revocation also cut off a stream. */
  speaker(connection: number, frame?: Uint8Array): boolean {
    for (const d of this.devices) {
      if (d.id !== connection) continue;
      if (
        !d.link.secure?.speaker ||
        !d.hello?.speaker ||
        isSimulator(d.hello) ||
        !this.privateScreen(d) ||
        !d.link.sendBinary
      )
        return false;
      if (frame) d.link.sendBinary(frame);
      return true;
    }
    return false;
  }

  /** Send one device the talk state as it is now (after a refusal: it shows the truth). */
  talkTruthTo(connection: number) {
    for (const d of this.devices)
      if (d.id === connection && d.hello) {
        d.cancelNote?.();
        d.cancelNote = null;
        return this.send(d, this.talkFor(d));
      }
  }

  /**
   * A calm bubble to one device (a refused answer or listen), then, `noteMs` later, the talk
   * state as it is then: the ask it could not answer stays open, and it shows again.
   */
  talkNoteTo(connection: number, text: string) {
    for (const d of this.devices)
      if (d.id === connection && d.hello) {
        d.cancelNote?.();
        this.send(d, { t: "talk", state: "error", text, mine: false, rev: this.talkRevision });
        d.cancelNote = this.clock.later(noteMs(text), () => {
          d.cancelNote = null;
          if (this.devices.has(d)) this.send(d, this.talkFor(d));
        });
        return;
      }
  }

  /** A device's `listen-start` was refused: its `dismiss` or `listen-end` that follows is its own. */
  listenRefused(connection: number) {
    for (const d of this.devices) if (d.id === connection) d.refusedListen = true;
  }

  /** Hear what devices say to the talk flow (one listener: the talk flow). */
  onTalkInput(fn: ((input: TalkInput) => void) | null) {
    this.talkListener = fn;
  }

  /** Hear devices' voice: listen-start, audio chunks, listen-end (one listener: voice.ts). */
  onVoiceInput(fn: ((input: VoiceInput) => void) | null) {
    this.voiceListener = fn;
  }

  /** Firmware updates over the air (ADR 0015, update/updates.ts): one listener. */
  onUpdates(hooks: UpdateHooks | null) {
    this.updateHooks = hooks;
  }

  /** Restore the current overlay and any row offer after the error bubble closes. */
  talkErrorTo(connection: number, text: string) {
    this.talkNoteTo(connection, text);
  }

  /** Tell one device connection to stop streaming audio (`stop`). */
  stopAudio(connection: number, reason: StopMessage["reason"]) {
    for (const d of this.devices)
      if (d.id === connection && d.hello) return this.send(d, { t: "stop", reason });
  }

  // ---------- the scene policy ----------

  /**
   * Feed the OS reducer, then arrange the owners that order by attention (in the same scene, so
   * a status change and the move it causes are one transition); send the scene if it changed;
   * drop widgets the OS let go of.
   */
  private input(input: OsInput, buttonFrom?: Session) {
    const now = this.clock.now();
    const reduced = reduce(this.os, input, now);
    // Older firmware dismisses a notice with a long top press, without naming the widget.
    // Check the actual reduction: a peek may have expired on this very press.
    if (
      buttonFrom &&
      reduced.widgets.length < this.os.widgets.length &&
      this.os.widgets.some(
        (w) => this.widgets.get(w.id)?.privateView && !reduced.widgets.some((x) => x.id === w.id),
      ) &&
      !this.privateScreen(buttonFrom)
    )
      return this.error(buttonFrom, "invalid", "a private widget needs a paired encrypted screen");
    const next = this.arranged(reduced, now);
    if (next === this.os) {
      // A hidden widget's new content: the open shelf shows it.
      if (!this.batching) this.updateShelf();
      return;
    }
    this.os = next;
    // In a batch (`batch`: a sweep) the screen changes once, at its end.
    if (this.batching) {
      this.batched = true;
      return;
    }
    this.settle();
  }

  /** After the OS state changed: the shelf, one scene, what left; the next tick. */
  private settle() {
    const next = this.os;
    const gone = [...this.widgets.keys()].filter((id) => !next.widgets.some((w) => w.id === id));
    this.updateShelf();
    this.sendScene();
    this.forgetShelf();
    for (const id of gone) this.drop(id);
    this.armTick();
  }

  /**
   * Run `fn`'s OS inputs as one change of the screen: every device gets one scene at the end
   * (#255: the panes Clear takes leave together, not one by one).
   */
  private batch<T>(fn: () => T): T {
    this.batching++;
    try {
      return fn();
    } finally {
      this.batching--;
      if (!this.batching && this.batched) {
        this.batched = false;
        this.settle();
      }
    }
  }

  /**
   * Something the open shelf may show changed. It opening and a change in which widgets are on it
   * go out at once; what they say is held to one patch per `PATCH_INTERVAL_MS` for the whole
   * shelf, however many widgets change, and the last state is always sent (`schedule`).
   */
  private updateShelf() {
    // Without a device nothing is sent and no timer runs: a `hello` gets the shelf as it is then.
    if (!this.os.shelf || !this.anyHello()) return;
    const w = this.shelfLive;
    const spec = w && this.shelfNow();
    if (w && spec && shelfIds(spec) === shelfIds(w.spec)) this.schedule(w);
    else this.showShelf();
  }

  private anyHello(): boolean {
    return [...this.devices].some((d) => d.hello);
  }

  /** The shelf composed from the widgets as they are now. */
  private shelfNow(includePrivate = false): WidgetSpec | null {
    return shelfSpec(
      this.os,
      (id) => {
        const w = this.widgets.get(id);
        const view = includePrivate && w?.privateView ? w.privateView : w;
        return view && ({ ...view.spec, state: view.state } as WidgetSpec);
      },
      this.clock.now(),
      this.utcOffset,
    );
  }

  /**
   * The open shelf's widget, defined or patched on every device (before its scene). A device that
   * has it gets a patch only when an item changed (`sendWidget`'s diff); its pointer stays on its
   * item by id (`roster`, #252), so a patch never moves what middle brings back.
   */
  private showShelf(only?: Session) {
    const spec = this.os.shelf ? this.shelfNow() : null;
    if (!spec) return;
    const shape = shapeOf(spec);
    const w: Live = this.shelfLive ?? {
      id: SHELF_WIDGET,
      spec,
      state: {},
      rev: 0,
      shape,
      owner: "hub",
      lastFlush: -Infinity,
      timer: null,
      settled: false,
    };
    if (w.shape !== shape) w.rev++;
    w.spec = spec;
    w.shape = shape;
    if (shelved(this.os).some((entry) => this.widgets.get(entry.id)?.privateView))
      w.privateView = { spec: this.shelfNow(true)!, state: {} };
    else delete w.privateView;
    this.shelfLive = w;
    if (!only) {
      w.timer?.();
      w.timer = null;
    }
    let sent = false;
    for (const d of only ? [only] : this.devices) if (d.hello && this.sendWidget(d, w)) sent = true;
    if (sent) w.lastFlush = this.clock.now();
  }

  /** The closed shelf's widget, forgotten on every device that has it (after the scene). */
  private forgetShelf() {
    if (this.os.shelf || !this.shelfLive) return;
    this.shelfLive.timer?.();
    this.shelfLive = null;
    for (const d of this.devices)
      if (d.sent.delete(SHELF_WIDGET)) this.send(d, { t: "forget", id: SHELF_WIDGET });
  }

  /**
   * The device's `shelf` (#252): open the shelf, while something is on it. `choose` on the
   * shelf's grid: the item's widget comes back full screen and the shelf closes. A tap on it is
   * the device's own (the OS ignores it).
   */
  private shelfEvent(d: Session, e: Event) {
    const device = describeDevice(d.who!);
    if (e.kind === "shelf") {
      if (e.open === false) {
        if (!this.os.shelf) return;
        this.input({ type: "shelf", open: false });
        return this.log(`shelf: closed on device ${device} (covered)`);
      }
      if (!shelved(this.os).length) return this.log(`shelf: empty, not opened on device ${device}`);
      const was = this.os.shelf;
      this.input({ type: "shelf" });
      return this.log(`shelf: ${was ? "in use" : "opened"} on device ${device}`);
    }
    if (e.kind === "tap") return this.input({ type: "tap", widget: SHELF_WIDGET });
    if (e.kind !== "choose") return this.error(d, "invalid", `no ${e.kind} on the shelf`);
    const entry = shelved(this.os).find((w) => shelfItemId(w) === e.value);
    if (!entry || !this.os.shelf)
      return this.error(d, "invalid", `"${e.value}" is not on the shelf (it changed meanwhile)`);
    if (
      this.widgets.get(entry.id)?.privateView &&
      (e.element !== "items" || !this.privateScreen(d))
    )
      return this.error(d, "invalid", "a private widget needs a paired encrypted screen");
    this.bringBack(entry.id);
    this.log(`${entry.id}: brought back from the shelf on device ${device}`);
  }

  /**
   * Every owner set to `attention`: its widgets in the attention order, among the places they
   * hold (the OS's `arrange`, which waits while the user is on a widget). Sent after every input,
   * and when a hold that runs out by itself ends (`armTick`), so a held order lands as soon as
   * the hold ends.
   */
  private arranged(s: OsState, now: number): OsState {
    for (const [owner, mode] of Object.entries(this.order)) {
      if (mode !== "attention") continue;
      const mine = s.widgets.flatMap((w) => {
        const live = this.widgets.get(w.id);
        if (live?.owner !== owner) return [];
        const { mark, since } = rootProps(live.spec);
        const began = elapsedFrom(since);
        return [
          {
            id: w.id,
            status: w.status,
            ...(mark ? { mark } : {}),
            ...(began !== undefined ? { since: began } : {}),
            ...(live.settled ? { settled: true } : {}),
          },
        ];
      });
      if (mine.length)
        s = reduce(s, { type: "arrange", widgets: this.attention.order(mine, now) }, now);
    }
    return s;
  }

  private get arranging(): boolean {
    return Object.values(this.order).includes("attention");
  }

  /** Tick at the OS's next deadline, or when a hold of the order ends (the calm, the got-it beat). */
  private armTick() {
    this.cancelTick?.();
    this.cancelTick = null;
    const hold = this.arranging ? orderHold(this.os, this.clock.now())?.until : null;
    const due = [nextDeadline(this.os), hold].filter((t): t is number => typeof t === "number");
    if (!due.length) return;
    const at = Math.min(...due);
    this.cancelTick = this.clock.later(Math.max(0, at - this.clock.now()), () => {
      this.cancelTick = null;
      this.input({ type: "tick" });
      this.armTick();
    });
  }

  /** The first `rev` of a widget shown under `id`: 0, or after the last one of an ask that left. */
  private reviveRev(id: string): number {
    const last = this.goneRevs.get(id);
    if (last === undefined) return 0;
    this.goneRevs.delete(id);
    return (last + 1) % 0x1_0000_0000;
  }

  /** Forget a widget the scene no longer has. */
  private drop(id: string) {
    const w = this.widgets.get(id);
    if (!w) return;
    w.timer?.();
    this.widgets.delete(id);
    if (asks(w.spec)) {
      this.goneRevs.delete(id);
      this.goneRevs.set(id, w.rev);
      for (const old of this.goneRevs.keys()) {
        if (this.goneRevs.size <= GONE_REVS_KEPT) break;
        this.goneRevs.delete(old);
      }
    }
    this.attention.forget(id);
    for (const finish of [...(this.waiters.get(id) ?? [])]) finish({ kind: "dismissed" });
    this.waiters.delete(id);
    for (const d of this.devices) if (d.sent.delete(id)) this.send(d, { t: "forget", id });
    this.emit({ kind: "gone", id, owner: w.owner });
  }

  // ---------- devices ----------

  /**
   * A new device connection: on the clear-text link (version 2) the hub sends the challenge; on
   * the encrypted one (3) the handshake did that job. The device must say `hello` first.
   */
  connect(link: DeviceLink): DeviceHandle {
    const c = link.secure ? null : challenge(this.signIn.directory.hubId);
    const d: Session = {
      id: this.nextConnection++,
      link,
      hello: null,
      grids: null,
      lifeline: null,
      lifelineSent: null,
      support: FULL_SUPPORT,
      catalog1: null,
      sent: new Map(),
      lastScene: "",
      cancelHello: null,
      nonce: c ? c.nonce : link.secure!.hash,
      version: c ? PLAIN_PROTOCOL_VERSION : PROTOCOL_VERSION,
      who: null,
      refusing: false,
      audio: false,
      listening: false,
      audioDropNoted: false,
      talkRefusalsNoted: new Set(),
      refusedListen: false,
      cancelNote: null,
      talkSent: "",
      askedAt: null,
    };
    this.devices.add(d);
    if (c) this.send(d, c.message);
    d.cancelHello = this.clock.later(HELLO_TIMEOUT_MS, () => {
      if (!d.hello) this.fatal(d, "hello-first", `no hello within ${HELLO_TIMEOUT_MS / 1000} s`);
    });
    return {
      receive: (data) =>
        typeof data === "string" ? this.receive(d, data) : this.receiveBinary(d, data),
      closed: (how) => {
        d.cancelHello?.();
        d.cancelNote?.();
        d.grids?.clear();
        if (d.who)
          this.voiceListener?.({ kind: "gone", connection: d.id, device: describeDevice(d.who) });
        this.updateHooks?.disconnected(d.id);
        if (this.leave(d) && d.who) {
          this.log(
            `device ${describeDevice(d.who)} disconnected (connection #${d.id}${how ? `, ${how}` : ""})`,
          );
          if (d.who.key) this.signIn.directory.seen?.(d.who.key, this.clock.now());
        }
      },
    };
  }

  /** A connection is over (false: it already was). The last device takes the shelf's timer along. */
  private leave(d: Session): boolean {
    const was = this.devices.delete(d);
    d.networks?.end({ ok: false, why: "dropped" });
    if (this.shelfLive?.timer && !this.anyHello()) {
      this.shelfLive.timer();
      this.shelfLive.timer = null;
    }
    return was;
  }

  /** This hub's id (16 bytes): what every device signature binds to. */
  get hubId(): Uint8Array {
    return this.signIn.directory.hubId;
  }

  /**
   * Connected devices that said hello, and who they are (`encrypted`: on protocol version 3).
   * `lifeline`: on the lifeline (another protocol version, updates only); `protocol`: the
   * version its `hello` said; `image`: its running image's SHA-256 when its `hello` said it.
   */
  connectedDevices(): (DeviceIdentity & {
    profile: string;
    firmware: string;
    protocol: number;
    lifeline: boolean;
    image?: string;
    networks?: true;
  })[] {
    return [...this.devices]
      .filter((d) => (d.hello || d.lifeline) && d.who)
      .map((d) => {
        const h = (d.hello ?? d.lifeline)!;
        return {
          ...d.who!,
          profile: d.hello?.profile ?? "?",
          firmware: h.firmware,
          protocol: h.v,
          lifeline: d.lifeline !== null,
          ...(h.image ? { image: h.image } : {}),
          ...(this.managesNetworks(d) ? { networks: true as const } : {}),
        };
      });
  }

  /** This link may carry `networks` now: negotiated, and still the pairing it signed in with. */
  private managesNetworks(d: Session): boolean {
    if (!d.networks || d.refusing || !d.hello || !d.who?.key) return false;
    const record = this.signIn.directory.lookup(d.who.key);
    return !!record && !record.phone && record.pairedAt === d.networks.pairedAt;
  }

  /**
   * One request about the networks of the shrimp paired as `name`, on the link it has now. Never
   * kept for a later one: a shrimp that is away is `offline`, and one that leaves is `dropped`.
   */
  async networks(name: string, action: NetworkAction): Promise<NetworksReply> {
    const d = [...this.devices].find(
      (x) => this.managesNetworks(x) && this.signIn.directory.lookup(x.who!.key!)?.name === name,
    );
    if (!d) return { ok: false, why: "offline" };
    if (d.networks!.busy) return { ok: false, why: "in-use" };
    if (!this.networksRate.take(d.who!.key!, this.clock.now())) return { ok: false, why: "rate" };
    return d.networks!.ask(action, this.clock, (m) => this.send(d, m));
  }

  private stillPaired(key: string): boolean {
    const record = this.signIn.directory.lookup(key);
    return !!record && !record.phone;
  }

  private privateScreen(d: Session): boolean {
    return !d.refusing && !!d.link.secure && !!d.who?.key && this.stillPaired(d.who.key);
  }

  /**
   * Close the connections of signed devices that are no longer paired (`device remove`). The
   * server calls it when the device store changes.
   */
  recheckDevices() {
    for (const d of [...this.devices])
      if (d.who?.key && !this.stillPaired(d.who.key)) {
        this.log(`device ${describeDevice(d.who)} was removed: closing its connection`);
        this.fatal(d, "not-paired", `not paired any more: key ${d.who.fingerprint}`);
      }
  }

  private error(d: Session, code: ErrorCode, message: string) {
    this.send(d, { t: "error", code, message: message.slice(0, 200) });
  }

  private fatal(d: Session, code: ErrorCode, message: string) {
    d.cancelHello?.();
    this.send(d, { t: "error", code, message: message.slice(0, 200), fatal: true });
    const line = `device ${d.hello?.device ?? d.link.remote ?? "?"} refused: ${message}`;
    // A device that was never signed in is a stranger; a flood of them must not flood the log.
    if (d.who) this.log(line);
    else this.refusals.line(line);
    this.leave(d);
    d.link.close(4000, code);
  }

  /**
   * A failed sign-in: one attempt per connection, answered after a short delay (so guessing is
   * slow and a flood of attempts stays a trickle), then closed. Logged with the fingerprint only.
   */
  private refuse(d: Session, code: "sign-in" | "not-paired", message: string, log: string) {
    d.cancelHello?.();
    d.cancelHello = null;
    d.refusing = true;
    this.refusals.line(
      `sign-in refused (${d.link.tailnet ? "tailnet" : d.link.lan ? "LAN" : "loopback"}, from ${d.link.remote ?? "?"}): ${log}`,
    );
    this.clock.later(this.signIn.failDelayMs, () => {
      if (!this.devices.has(d)) return;
      this.send(d, { t: "error", code, message: message.slice(0, 200), fatal: true });
      this.leave(d);
      d.link.close(4000, code);
    });
  }

  private receive(d: Session, text: string) {
    if (!this.devices.has(d) || d.refusing) return;
    if (
      text.length > MAX_DEVICE_MESSAGE &&
      !(d.networks && text.length <= MAX_NETWORKS_RESULT && peekType(text) === "networks-result")
    )
      return this.error(d, "invalid", "message too large");
    // The lifeline (ADR 0015, section 5): on the encrypted link a `hello` is read by its frozen
    // head first, whatever else it carries; a version this hub does not serve fully goes on the
    // lifeline instead of being refused.
    const type = peekType(text);
    if (d.lifeline) return this.lifelineReceive(d, text, type);
    if (d.link.secure && type === "hello" && !d.hello) {
      const head = parseHelloHead(text);
      if (head && !fullySpoken(head.v)) return this.lifelineHello(d, head);
    }
    const parsed = parseDeviceMessage(text);
    if (!parsed.ok) {
      // A pairing message belongs inside a pair-mode link only (ADR 0010, section 5): fatal.
      if (isPairingType(peekType(text)))
        return this.fatal(d, "invalid", "a pairing message on a link that is not pairing");
      if (!d.hello) return this.fatal(d, "hello-first", `expected a hello: ${parsed.error}`);
      if (type === "networks-result") d.networks?.end({ ok: false, why: "unreadable" });
      return this.error(d, "invalid", parsed.error);
    }
    const m = parsed.message;
    if (m.t === "hello") return this.hello(d, m);
    if (!d.hello) return this.fatal(d, "hello-first", "say hello first");
    if (m.t === "networks-result") {
      if (!d.networks) return this.error(d, "invalid", "networks unavailable");
      return d.networks.answer(m);
    }
    if (m.t === "update-state") return this.updateState(d, m);
    if (m.t === "firmware-trust") return this.firmwareTrust(d, m);
    // The owner's Yes to going back exists only on the lifeline ("Your hub is older", ADR 0015,
    // sections 2 and 5): a shrimp the hub serves fully has none, and gets no downgrade from it.
    if (m.t === "update-request") return this.refuseRequest(d, ONLY_NEWER, "it is served fully");
    this.event(d, m);
  }

  /**
   * A `hello` of a protocol version this hub does not serve fully, on the encrypted link (ADR
   * 0015, section 5): signed in as any other, then on the lifeline. The hub answers with a
   * non-fatal `version` error in words and a `lifeline` message (its versions, its release, the
   * firmware it can offer), never `welcome`: an image that runs here on the lifeline never proves
   * itself, and goes back by itself.
   */
  private lifelineHello(d: Session, head: HelloHead) {
    const verdict = checkSignIn(head, {
      directory: this.signIn.directory,
      nonce: d.nonce,
      via: d.link.lan ? "lan" : "loopback",
      lanAllowUnsigned: this.signIn.lanAllowUnsigned,
      secure: true,
      dev: this.signIn.dev,
      localTool: d.link.localTool === true,
    });
    if (!verdict.ok) return this.refuse(d, verdict.code, verdict.message, verdict.log);
    if (d.who && d.who.key !== verdict.who.key)
      return this.refuse(d, "sign-in", "a connection keeps its key", "hello changed the key");
    d.cancelHello?.();
    d.cancelHello = null;
    const again = d.lifeline !== null;
    d.lifeline = head;
    d.version = head.v;
    d.who = verdict.who;
    this.replaceOlder(d);
    this.signedIn(d.who.name, head.firmware);
    if (!again) {
      this.log(
        `device ${describeDevice(d.who)} is on the lifeline (connection #${d.id}, firmware ${printable(head.firmware)}${d.link.remote ? `, from ${d.link.remote}` : ""}): ${versionWords(head.v)}`,
      );
      if (d.who.key) this.signIn.directory.seen?.(d.who.key, this.clock.now());
    }
    this.error(d, "version", versionWords(head.v));
    const peer = this.updatePeer(d);
    this.sendLifeline(d, true);
    if (!again && peer) this.updateHooks?.connected(peer);
  }

  /**
   * The `lifeline` message: the hub's versions, its release, and the firmware this shrimp may go
   * back to. Only a paired shrimp newer than the hub hears images, and only those it will take
   * (an image signed by this hub's key only when it trusts that key, as the hub knows it): a
   * list it refuses would make its Yes do nothing. `always`: also when the list did not change
   * (its `hello`); else only when it did (its trust of the hub's key changed).
   */
  private sendLifeline(d: Session, always: boolean) {
    const peer = this.updatePeer(d);
    const firmware =
      peer && d.lifeline && d.lifeline.v > PROTOCOL_VERSION && this.servesImages(d)
        ? (this.updateHooks?.lifelineImages?.(peer.key) ?? [])
        : [];
    const list = JSON.stringify(firmware);
    if (!always && list === d.lifelineSent) return;
    d.lifelineSent = list;
    this.send(d, {
      t: "lifeline",
      v: PROTOCOL_VERSION,
      oldest: OLDEST_FULL_VERSION,
      hub: this.version.slice(0, 32) || "?",
      firmware,
    });
  }

  /**
   * On the lifeline only the update messages travel (packages/protocol `LIFELINE_FROM_DEVICE`);
   * every other message is answered with the non-fatal `version` error, and nothing else
   * happens.
   */
  private lifelineReceive(d: Session, text: string, type: unknown) {
    if (type === "hello") {
      const head = parseHelloHead(text);
      if (head && !fullySpoken(head.v) && head.v === d.lifeline!.v)
        return this.lifelineHello(d, head);
      return this.fatal(d, "version", "a connection keeps the protocol version of its first hello");
    }
    if (type !== "hello" && lifelineFromDevice(typeof type === "string" ? type : null)) {
      const parsed = parseDeviceMessage(text);
      if (!parsed.ok) return this.error(d, "invalid", parsed.error);
      const m = parsed.message;
      if (m.t === "update-state") return this.updateState(d, m);
      if (m.t === "firmware-trust") return this.firmwareTrust(d, m);
      if (m.t === "update-request") return this.updateRequest(d, m);
    }
    this.error(d, "version", versionWords(d.lifeline!.v));
  }

  /**
   * A binary frame: an audio chunk (epic #102, packages/protocol `audio.ts`). Only after `hello`,
   * only from a device that may talk (`mayTalk`, the one rule for audio and talk: on this machine,
   * or paired on an encrypted link, or `--remote-talk`); voice drops chunks with no utterance open.
   * On version 3 the frame arrived as the link's binary kind (`0x02`), on version 2 as a binary
   * WebSocket frame: the same bytes.
   */
  private receiveBinary(d: Session, bytes: Uint8Array) {
    if (!this.devices.has(d) || d.refusing) return;
    if (d.lifeline) return this.error(d, "version", versionWords(d.lifeline.v));
    if (!d.hello) return this.fatal(d, "hello-first", "say hello first (a binary frame came)");
    const device = describeDevice(d.who!);
    if (!mayTalk(d.link, this.remoteTalk, d.who!.name !== null)) {
      if (d.audioDropNoted) return;
      d.audioDropNoted = true;
      this.refusals.line(
        `voice: dropped audio from device ${device} (${d.link.lan ? "LAN" : "through --allow-host"}, ${d.link.secure ? "encrypted, not paired" : "not encrypted"}): audio crosses this link only paired and encrypted, or with serve --remote-talk (logged once per connection)`,
      );
      return;
    }
    const f = parseBinaryFrame(bytes);
    if (!f.ok) return this.error(d, "invalid", f.error);
    this.voiceListener?.({
      kind: "chunk",
      connection: d.id,
      device,
      seq: f.chunk.seq,
      audio: f.chunk.audio,
    });
  }

  private hello(d: Session, m: Hello) {
    // The clear-text link speaks version 2 alone; the encrypted one N and N−1 (any other version
    // went on the lifeline before it got here). A connection keeps the version it said first.
    const speaks = d.link.secure
      ? fullySpoken(m.v) && (d.hello === null || m.v === d.version)
      : m.v === d.version;
    if (!speaks)
      return this.fatal(
        d,
        "version",
        d.link.secure
          ? `this link speaks protocol versions ${OLDEST_FULL_VERSION} and ${PROTOCOL_VERSION}, not ${m.v}`
          : `this hub speaks protocol version ${d.version}, not ${m.v}`,
      );
    if (d.link.secure) d.version = m.v;
    const verdict = checkSignIn(m, {
      directory: this.signIn.directory,
      nonce: d.nonce,
      via: d.link.lan ? "lan" : "loopback",
      lanAllowUnsigned: this.signIn.lanAllowUnsigned,
      secure: d.link.secure !== undefined,
      dev: this.signIn.dev,
      localTool: d.link.localTool === true,
    });
    if (!verdict.ok) return this.refuse(d, verdict.code, verdict.message, verdict.log);
    // A connection keeps the identity it signed in with (a later hello may repeat it).
    if (d.who && d.who.key !== verdict.who.key)
      return this.refuse(d, "sign-in", "a connection keeps its key", "hello changed the key");
    if (!(PROFILE_IDS as readonly string[]).includes(m.profile))
      return this.fatal(
        d,
        "profile",
        `unknown profile "${m.profile}"; known: ${PROFILE_IDS.join(", ")}`,
      );
    // Widgets are written for one catalog version: a device on another would draw them wrong
    // (ADR 0002, amendment 2), so it is told to update instead. Except version 1, the board on
    // the desk until its firmware follows (#68): it gets the widgets compiled down (catalog1.ts).
    if (m.catalog !== SCHEMA_VERSION && m.catalog !== COMPAT_CATALOG)
      return this.fatal(
        d,
        "catalog",
        `this hub speaks catalog version ${SCHEMA_VERSION}, not ${m.catalog}${m.catalog < SCHEMA_VERSION ? ": update the device's firmware" : ""}`,
      );
    d.cancelHello?.();
    d.cancelHello = null;
    const again = d.hello !== null;
    d.grids?.clear();
    d.grids =
      m.gridPatches && m.catalog !== COMPAT_CATALOG
        ? new GridBatch(this.clock, (text) => {
            if (this.devices.has(d)) d.link.send(text);
          })
        : null;
    d.hello = m;
    d.who = verdict.who;
    this.replaceOlder(d);
    this.signedIn(d.who.name, m.firmware);
    d.catalog1 = m.catalog === COMPAT_CATALOG ? { elements: m.elements } : null;
    d.support = d.catalog1
      ? catalog1Support(m.elements)
      : m.elements
        ? new Set(m.elements as ElementType[])
        : FULL_SUPPORT;
    d.sent.clear();
    d.lastScene = "";
    d.rowEdits = undefined;
    if (
      m.rowEdits &&
      m.v === 3 &&
      m.touch &&
      !d.catalog1 &&
      d.support.has("List") &&
      d.link.secure?.rowEdits &&
      d.who.key
    ) {
      const paired = this.signIn.directory.lookup(d.who.key);
      if (paired && !paired.phone)
        d.rowEdits = { pairedAt: paired.pairedAt, covered: this.talkFor(d).state !== "idle" };
    }
    d.networks?.end({ ok: false, why: "dropped" }); // a second hello: the shrimp starts over
    d.networks = undefined;
    if (m.networks && m.v === PROTOCOL_VERSION && d.link.secure?.networks && d.who.key) {
      const paired = this.signIn.directory.lookup(d.who.key);
      if (paired && !paired.phone) d.networks = new LinkNetworks(paired.pairedAt);
    }
    if (!again) {
      this.log(
        `device ${describeDevice(d.who)} connected (connection #${d.id}, ${m.profile}, firmware ${printable(m.firmware)}${d.link.remote ? `, from ${d.link.remote}` : ""}${d.link.tailnet ? ", tailnet" : d.link.lan ? ", LAN" : ""}, ${d.link.secure ? "encrypted" : "not encrypted"})`,
      );
      if (this.speaker(d.id)) this.log(`playback: speaker ready on connection #${d.id}`);
      if (d.catalog1)
        this.log(
          `device ${describeDevice(d.who)} speaks catalog version 1: widgets are compiled down for it until its firmware is updated`,
        );
      if (verdict.unsignedOnLan)
        this.log(`WARNING: device ${m.device} is in UNSIGNED on the LAN (--lan-allow-unsigned)`);
      if (d.who.key) this.signIn.directory.seen?.(d.who.key, this.clock.now());
    }
    // Full state: the device drops what it holds on welcome; every widget, then the scene.
    const now = this.clock.now();
    this.send(d, {
      t: "welcome",
      v: d.version,
      hub: this.version,
      now,
      utcOffset: this.utcOffset(now),
      ...(d.who?.name ? { name: d.who.name } : {}),
      // The talk state as it is now, idle too (#100): a device that reconnects shows the truth.
      talk: this.talkFor(d),
      // The device's `dismiss` hides what is alive (ADR 0017, #251); `shelf` opens it (#252).
      shelf: SHELF_LEVEL,
    });
    for (const id of this.ids()) {
      const w = this.widgets.get(id);
      if (w) this.sendWidget(d, w);
    }
    this.showShelf(d);
    this.sendScene(d);
    // Again on its own, for firmware that does not read `welcome`'s `talk`.
    if (this.talk.state !== "idle") this.send(d, this.talkFor(d));
    if (this.pairingOpen && wantsPairingNotice(d)) this.send(d, { t: "pairing", open: true });
    if (!again) {
      const peer = this.updatePeer(d);
      if (peer) this.updateHooks?.connected(peer);
    }
  }

  /**
   * After a Wi-Fi drop the board comes back before the hub has noticed that its old socket is
   * dead. One key is one device: close the older connection first, so its late close is not
   * read as the board dropping again.
   */
  private replaceOlder(d: Session) {
    if (!d.who?.key) return;
    for (const old of [...this.devices]) {
      if (old === d || old.who?.key !== d.who.key) continue;
      this.log(
        `device ${describeDevice(d.who)} signed in again (connection #${d.id}): closing its earlier connection #${old.id}`,
      );
      old.cancelHello?.();
      this.leave(old);
      old.link.close(4001, "replaced");
    }
  }

  /**
   * A device that may be offered a firmware update over the air (ADR 0015): signed in with a
   * paired key, on the encrypted link (protocol version 3) that carries binary frames to it, in
   * full or on the lifeline. Never a device on the clear-text version 2 link, never an unpaired
   * one.
   */
  private updatePeer(d: Session): UpdatePeer | null {
    const link = d.link;
    const send = link.sendBinary?.bind(link);
    const h = d.hello ?? d.lifeline;
    if (!link.secure || !send || !h) return null;
    const paired = d.who?.key ? this.signIn.directory.lookup(d.who.key) : null;
    if (!paired || !d.who?.key) return null;
    return {
      connection: d.id,
      key: d.who.key,
      name: paired.name,
      model: h.device,
      firmware: h.firmware,
      ...(h.image !== undefined ? { image: h.image } : {}),
      ...(h.order !== undefined ? { order: h.order } : {}),
      protocol: h.v,
      lifeline: d.lifeline !== null,
      send: (m) => this.send(d, m),
      sendBinary: (bytes) => send(bytes),
    };
  }

  /**
   * The shrimp asks for the hub's firmware (the owner's Yes on its panel to "Downgrade to
   * <version>?"): only on the lifeline of a shrimp newer than the hub, paired, encrypted.
   * Every refusal reaches the shrimp in words (a non-fatal `error` `update`), so its screen says
   * why the Yes did nothing.
   */
  private updateRequest(d: Session, m: UpdateRequest) {
    if (!d.lifeline || d.lifeline.v <= PROTOCOL_VERSION)
      return this.refuseRequest(d, ONLY_NEWER, "it is not newer than the hub");
    if (!this.updatePeer(d)) return this.refuseRequest(d, REFUSED.notPaired, "it is not paired");
    if (!this.servesImages(d))
      return this.refuseRequest(
        d,
        REFUSED.simulator,
        "a simulator gets the hub's firmware only from a hub run with --dev",
      );
    if (!this.updateHooks?.request)
      return this.refuseRequest(d, REFUSED.none, "the hub offers none");
    const why = this.updateHooks.request(d.id, m);
    if (why) this.error(d, "update", why);
  }

  /**
   * Whether the hub's own images go to this device on the lifeline. "Newer than the hub" is the
   * device's own claim, and the images are the owner's builds: a simulator (`firmware` `lab…`,
   * devices.ts `isSimulator`) gets none unless the hub runs with `--dev`.
   */
  private servesImages(d: Session): boolean {
    return this.signIn.dev || !isSimulator(d.lifeline ?? d.hello ?? {});
  }

  /** When the log last said a device's `update-request` was refused (by key, or connection),
   * and how many it left out since. */
  private refusalsLogged = new Map<string, { at: number; quiet: number }>();

  /**
   * An `update-request` the hub turns down: the shrimp hears `why` every time, the log `log` at
   * most once per {@link REQUEST_MS} per device (with how many it left out).
   */
  private refuseRequest(d: Session, why: string, log: string) {
    const key = d.who?.key ?? `#${d.id}`;
    const now = this.clock.now();
    const was = this.refusalsLogged.get(key);
    if (!was || now - was.at >= REQUEST_MS) {
      const more = was?.quiet ? ` (${was.quiet} more left out of the log)` : "";
      this.log(
        `device ${d.who ? describeDevice(d.who) : `#${d.id}`} asks for the hub's firmware: refused, ${log}${more}`,
      );
      if (this.refusalsLogged.size >= 256)
        for (const [k, v] of this.refusalsLogged)
          if (now - v.at >= REQUEST_MS) this.refusalsLogged.delete(k);
      this.refusalsLogged.set(key, { at: now, quiet: 0 });
    } else was.quiet++;
    this.error(d, "update", why);
  }

  /** What a device says about a firmware update: on the encrypted link of a paired device only. */
  private updateState(d: Session, m: UpdateState) {
    if (!this.updatePeer(d))
      return this.error(
        d,
        "invalid",
        "firmware updates travel on the encrypted link of a paired device only",
      );
    this.updateHooks?.state(d.id, m);
  }

  /** A shrimp's answer about this hub's firmware key: like an update, encrypted and paired only. */
  private firmwareTrust(d: Session, m: FirmwareTrust) {
    if (!this.updatePeer(d))
      return this.error(
        d,
        "invalid",
        "the firmware key is answered on the encrypted link of a paired device only",
      );
    this.updateHooks?.firmwareTrust(d.id, m);
    // On the lifeline, what it may go back to follows what it trusts.
    if (d.lifeline) this.sendLifeline(d, false);
  }

  /**
   * A pairing window opened or closed (#132, the pairing core's `onWindow`): every signed
   * version 2 device hears it, and again after its `welcome` while the window is open. A board
   * paired the old way then asks to pair over version 3; one that does not know the message
   * ignores it. Encrypted devices are paired already and get nothing.
   */
  pairingWindow(open: boolean) {
    if (this.pairingOpen === open) return;
    this.pairingOpen = open;
    for (const d of this.devices)
      if (d.hello && !d.refusing && wantsPairingNotice(d)) this.send(d, { t: "pairing", open });
  }

  private event(d: Session, e: Event) {
    // Offers are single-use and local to this signed connection. The ordinary replay
    // cache is keyed by a self-reported device name, which two peers may share.
    if (e.kind === "set-row") return this.setRow(d, e);
    if (e.n !== undefined) {
      const seen = this.seen.get(d.hello!.device) ?? [];
      const repeat = seen.includes(e.n);
      if (!repeat) this.seen.set(d.hello!.device, [...seen, e.n].slice(-SEEN_EVENTS));
      if (repeat) return this.send(d, { t: "ack", n: e.n });
    }
    this.handleEvent(d, e);
    if (e.n !== undefined) this.send(d, { t: "ack", n: e.n });
  }

  private setRow(d: Session, e: SetRowEvent) {
    const edits = d.rowEdits;
    if (!edits) return this.error(d, "invalid", "checklist edits unavailable");
    const target = this.rowTarget(d, sceneOf(this.os));
    const current = edits.offer;
    let rowResult: Ack["rowResult"] = "stale";
    if (current?.offer === e.offer) {
      edits.offer = undefined;
      if (target?.drawing === current.drawing) rowResult = target.set(target.id, e.row, e.done);
    }
    this.send(d, { t: "ack", n: e.n, rowResult });
    // A failed save needs a new press, even if the drawing did not change.
    this.sendScene(d);
  }

  private handleEvent(d: Session, e: Exclude<Event, SetRowEvent>) {
    if (e.kind === "button")
      return this.input({ type: "button", button: e.button, press: e.press }, d);
    if (e.kind === "shelf" || ("widget" in e && e.widget === SHELF_WIDGET))
      return this.shelfEvent(d, e);
    if (
      e.kind === "say" ||
      e.kind === "talk" ||
      e.kind === "listen-start" ||
      e.kind === "listen-end"
    ) {
      const device = describeDevice(d.who!);
      if (!this.talkListener) return this.error(d, "invalid", "this hub has no talk flow");
      // The reply's own clock (design round 8): `shown` and `hold` answer nothing and change no
      // listen; from a device that may not talk they are only dropped (it shows the bubble too).
      // `unshown` (an approval under safe mode's card or an update's) likewise only informs.
      const pacing =
        e.kind === "talk" &&
        (e.answer === "shown" || e.answer === "hold" || e.answer === "unshown");
      if (
        pacing &&
        (!seesTalk(d, this.talkLocalTo) || !mayTalk(d.link, this.remoteTalk, d.who!.name !== null))
      )
        return;
      if (!mayTalk(d.link, this.remoteTalk, d.who!.name !== null)) {
        const what = { say: "sentence", talk: "talk answer" }[e.kind as string] ?? e.kind;
        // Once per kind and connection: a refused board double-pressing again and again is not
        // news after the first, and must not fill the shared refusal log.
        if (!d.talkRefusalsNoted.has(what)) {
          d.talkRefusalsNoted.add(what);
          this.refusals.line(
            `talk: refused a ${what} from device ${device} (${d.link.lan ? "LAN" : "through --allow-host"}, ${d.link.secure ? "encrypted, not paired" : "not encrypted"}): only devices on this machine or paired devices on an encrypted link may talk to the brain (serve --remote-talk opens it; logged once per connection)`,
          );
        }
        // Audio follows the same rule as talk: off this machine only paired on an encrypted
        // link (version 3), or with --remote-talk.
        if (e.kind === "listen-start" && e.format) this.send(d, { t: "stop", reason: "refused" });
        // The overlay on that device must not hang listening or thinking: a calm bubble, to
        // it alone, which it closes by itself (the device's error time, shrimp_core::overlay).
        // Not for a dismiss: the overlay is closing already.
        if (!(e.kind === "talk" && e.answer === "dismiss"))
          this.send(d, { t: "talk", state: "error", text: TALK_REFUSED });
        return this.error(
          d,
          "invalid",
          "talking to the shrimp is only open to devices on the hub's machine or paired devices on an encrypted link (serve --remote-talk)",
        );
      }
      const party: TalkParty = { device, who: talkKey(d.who!), connection: d.id };
      if (pacing)
        return this.talkListener({
          kind: "answer",
          answer: e.answer,
          ...(e.rev !== undefined ? { rev: e.rev } : {}),
          ...(e.approval !== undefined ? { approval: e.approval } : {}),
          ...(e.why !== undefined ? { why: e.why } : {}),
          ...(d.who!.name ? { name: d.who!.name } : {}),
          ...party,
          link: {
            lan: Boolean(d.link.lan),
            proxied: Boolean(d.link.proxied),
            encryptedAndPaired: false,
            shrimp: false,
          },
        });
      // A listen this hub refused (`stop busy`: another device's exchange, or the shrimp is on
      // the last sentence) ends on the device; what it says about it next is about its own view
      // only (firmware before talk ownership closes it after 8 s of silence with `dismiss`, or
      // sends `listen-end` on the press): never someone's running turn (#100).
      // A dismiss that names a revision is deliberate (newer firmware ends a refused listen on
      // `stop` and sends nothing for it): only the rev-less one of older firmware is filtered.
      // The hub's backstop for the device's question guard (the second review of round 8): a
      // Yes or No sooner after the question reached this device than the shrimp rises and a
      // person could read is a press meant for something else (or a device that does not
      // guard). Refused, logged; the question stays open and shows again on that device.
      if (
        e.kind === "talk" &&
        (e.answer === "yes" || e.answer === "no") &&
        d.askedAt !== null &&
        this.clock.now() - d.askedAt < QUESTION_TAKES_MS
      ) {
        this.log(
          `talk: a ${e.answer} from device ${device} ${this.clock.now() - d.askedAt} ms after the question reached it (before ${QUESTION_TAKES_MS} ms): too soon to have been read; refused, the question stays`,
        );
        d.talkSent = "";
        return this.talkTruthTo(d.id);
      }
      if (e.kind === "listen-start" || (e.kind === "talk" && e.rev !== undefined))
        d.refusedListen = false;
      else if (
        d.refusedListen &&
        ((e.kind === "talk" && e.answer === "dismiss") || e.kind === "listen-end")
      ) {
        d.refusedListen = false;
        this.log(
          `talk: ${e.kind === "listen-end" ? "listen-end" : "dismiss"} from device ${device} after its refused listen: it closes only its own view`,
        );
        return this.talkTruthTo(d.id);
      }
      // A dismiss of an exchange that is over (its `rev` from before the one on show opened):
      // that device's view only; it shows the truth again.
      if (
        e.kind === "talk" &&
        e.answer === "dismiss" &&
        e.rev !== undefined &&
        this.talk.state !== "idle" &&
        revBefore(e.rev, this.exchangeRevision)
      ) {
        this.log(`talk: device ${device} dismissed an exchange that is over: its view only`);
        return this.talkTruthTo(d.id);
      }
      // A late dismiss or a press on a busy note must never reach the owner's
      // conversation or tell Voice to discard the owner's audio.
      if (e.kind === "talk" && e.answer === "dismiss" && !seesTalk(d, this.talkLocalTo))
        return this.talkTruthTo(d.id);
      if (e.kind === "listen-end" && !d.listening && !e.text && d.hello?.audio)
        // The hub's own `listening` (after a reply that awaits) on a device that never started
        // capture for it: nothing was recorded. The device starts capture itself (protocol
        // README, "Talking"); firmware before that sends this press alone.
        this.log(
          `talk: device ${device} sent listen-end without a listen-start: no audio was recorded`,
        );
      d.listening = e.kind === "listen-start";
      if (e.kind === "talk" && e.answer === "dismiss") {
        d.audio = false;
        this.voiceListener?.({ kind: "dismiss", connection: d.id, device });
      }
      // Voice (epic #102): a listen-start with a `format` streams audio, which voice hears (it
      // sets the talk state itself, warms speech to text, and tells the device `stop` if it
      // cannot listen); without one the device types (#118's stand-in) and the talk flow alone
      // shows `listening`. The listen-end that follows audio goes to voice; one with typed text
      // goes to the talk flow, and any audio still open counts for nothing.
      if (e.kind === "listen-start") {
        if (d.audio) this.voiceListener?.({ kind: "dismiss", connection: d.id, device });
        d.audio = !!e.format;
        if (e.format) {
          if (!this.voiceListener) {
            d.audio = false;
            return this.send(d, { t: "stop", reason: "unavailable" });
          }
          return this.voiceListener({
            kind: "start",
            connection: d.id,
            device,
            who: party.who,
            format: e.format,
          });
        }
      }
      if (e.kind === "listen-end" && d.audio) {
        d.audio = false;
        if (!e.text)
          return this.voiceListener?.({ kind: "end", connection: d.id, device, who: party.who });
        this.voiceListener?.({ kind: "dismiss", connection: d.id, device });
      }
      return this.talkListener(
        e.kind === "say"
          ? { kind: "say", text: e.text, ...party }
          : e.kind === "listen-start"
            ? { kind: "listen-start", ...party }
            : e.kind === "listen-end"
              ? { kind: "listen-end", ...(e.text ? { text: e.text } : {}), ...party }
              : {
                  kind: "answer",
                  answer: e.answer,
                  ...(e.approval ? { approval: e.approval } : {}),
                  ...(e.rev !== undefined ? { rev: e.rev } : {}),
                  ...party,
                  link: {
                    lan: Boolean(d.link.lan),
                    proxied: Boolean(d.link.proxied),
                    // The same test as `mayTalk`'s own clause, without `--remote-talk`.
                    encryptedAndPaired: d.link.secure !== undefined && d.who!.name !== null,
                    // Its Yes counts as "a Yes on a shrimp" (loosening a setting): looked up
                    // now, so `device trust` applies without a reconnect.
                    shrimp:
                      d.link.secure !== undefined &&
                      d.who!.key !== null &&
                      d.who!.name !== null &&
                      this.signIn.directory.lookup(d.who!.key)?.trusted === true,
                  },
                },
      );
    }
    // The control centre's tile "Clear" (#255): the sweep the assistant's `put_away` with `all`
    // does, as the hub itself (the person on the device clears every owner's widgets).
    if (e.kind === "clear") {
      const ids = this.sweep();
      const allowed =
        ids.some((id) => this.widgets.get(id)?.privateView) && !this.privateScreen(d)
          ? ids.filter((id) => !this.widgets.get(id)?.privateView)
          : ids;
      const r = this.putAway(allowed, undefined, { onDevice: true });
      return this.log(
        `clear on device ${describeDevice(d.who!)}: ${r.dismissed.length} dismissed, ${r.hidden.length} hidden, ${r.spared.length} spared`,
      );
    }
    const w = this.widgets.get(e.widget);
    if (!w) return this.error(d, "unknown-widget", `no widget "${e.widget}"`);
    if (w.privateView && ((e.kind !== "dismiss" && e.kind !== "tap") || !this.privateScreen(d)))
      return this.error(d, "invalid", "not available on a private widget");
    // Sent away on the device (a hold of left, a flick to the side): put away (ADR 0017). A
    // finished widget is dismissed and its owner hears it; one that is alive goes to the shelf
    // and its owner hears nothing; a question is never put away.
    if (e.kind === "dismiss") {
      const entry = this.os.widgets.find((x) => x.id === w.id);
      const as = entry ? this.putAwayAs(w, entry) : "dismiss";
      if (as === "spare") return this.error(d, "invalid", "a question is answered, never put away");
      // A dismissal: its owner hears `dismiss` (then `gone`), as before the shelf.
      if (as === "dismiss") this.emit({ kind: "dismiss", id: w.id, owner: w.owner });
      const did = this.putAwayOne(w);
      const where = did === "hide" ? "put on the shelf" : did === "spare" ? "spared" : "dismissed";
      this.log(`${w.id}: ${where} on device ${describeDevice(d.who!)}`);
      return;
    }
    // A tap on a pane (touch, #145): the middle button on that pane; the OS decides what opens.
    if (e.kind === "tap") return this.input({ type: "tap", widget: w.id });
    const el = w.spec.elements[e.element];
    if (e.kind === "choose") {
      if (!el || (el.type !== "Choice" && el.type !== "PhoneOption"))
        return this.error(d, "unknown-widget", `no choice "${e.element}" in "${w.id}"`);
      const options = resolved(el.props.options, w.state) as { label: string; value: string }[];
      // An answer to what this device showed: a `rev` that is not the widget's now answered a
      // question replaced meanwhile (a held button, a late frame). Refused; the ask stays (#100).
      if (e.rev !== undefined && e.rev !== w.rev) {
        this.log(
          `${w.id}: a choice from device ${describeDevice(d.who!)} answered rev ${e.rev}, not ${w.rev}: it changed meanwhile; refused`,
        );
        return this.talkNoteTo(d.id, STALE_REFUSED);
      }
      const option = options?.find((o) => o.value === e.value);
      if (!option)
        return this.error(d, "invalid", `"${e.value}" is not an option of "${e.element}"`);
      this.input({
        type: "input",
        widget: w.id,
        element: e.element,
        event: "choose",
        value: e.value,
      });
      this.log(`${w.id}: "${option.value}" chosen on device ${describeDevice(d.who!)}`);
      // The same test as a talk answer's (`encryptedAndPaired` there), never widened by flags.
      const encryptedAndPaired = d.link.secure !== undefined && d.who!.name !== null;
      for (const finish of [...(this.waiters.get(w.id) ?? [])])
        finish({
          kind: "chosen",
          value: option.value,
          label: option.label,
          by: d.who!,
          connection: d.id,
          encryptedAndPaired,
          ...(e.rev !== undefined ? { rev: e.rev } : {}),
        });
      this.emit({
        kind: "choose",
        id: w.id,
        owner: w.owner,
        element: e.element,
        value: option.value,
        label: option.label,
        encryptedAndPaired,
        device: describeDevice(d.who!),
        ...(d.who!.name ? { name: d.who!.name } : {}),
        ...(e.rev !== undefined ? { rev: e.rev } : {}),
      });
      return;
    }
    // toggle: the device already shows the new state; the hub takes it over (confirms it).
    if (!el || el.type !== "Toggle")
      return this.error(d, "unknown-widget", `no toggle "${e.element}" in "${w.id}"`);
    this.log(
      `${w.id}: ${e.element} turned ${e.value ? "on" : "off"} on device ${describeDevice(d.who!)}`,
    );
    const on = el.props.on as unknown;
    if (typeof on === "object" && on !== null && "$state" in on)
      w.state = setPointer(w.state, (on as { $state: string }).$state, e.value);
    else
      w.spec = {
        ...w.spec,
        elements: { ...w.spec.elements, [e.element]: { ...el, props: { on: e.value } } },
      } as WidgetSpec;
    this.schedule(w);
    this.input({
      type: "input",
      widget: w.id,
      element: e.element,
      event: "toggle",
      value: e.value,
    });
    this.emit({ kind: "toggle", id: w.id, owner: w.owner, element: e.element, value: e.value });
  }

  /**
   * The owner's phone answers a widget's question (ADR 0014): what a device's `choose` does, by
   * the phone, on the widget's first Choice (or PhoneOption). Its answer counts as one from an
   * encrypted, paired link (the owner role exists only there); the app's ask, the `ask` tool and
   * the agents hear it as they hear a shrimp's, with `phone` set. Refused when the widget is gone
   * (someone answered first) or the value is not one of its options.
   *
   * `rev`: the widget's revision the phone showed (`AskItem.rev`). One that is not the widget's
   * now answered a question replaced meanwhile: refused (`stale`), the ask stays (#100). Absent
   * (an app from before talk ownership): its Yes never approves an app's connection call
   * (apps/mcp.ts), as a shrimp's without one.
   */
  chooseAsOwner(
    id: string,
    value: string,
    phone: { name: string; fingerprint: string },
    rev?: number,
  ): Result<{ label: string }> {
    const w = this.widgets.get(id);
    if (!w || this.os.widgets.some((x) => x.id === id && x.leaving !== undefined))
      return { ok: false, error: "gone" };
    if (rev !== undefined && rev !== w.rev) {
      this.log(
        `${w.id}: a choice from the phone ${phone.name} answered rev ${rev}, not ${w.rev}: it changed meanwhile; refused`,
      );
      return { ok: false, error: "stale" };
    }
    const element = Object.entries(w.spec.elements).find(
      ([, el]) => el.type === "Choice" || el.type === "PhoneOption",
    );
    if (!element) return { ok: false, error: "not a question" };
    const [key, el] = element;
    const options = resolved((el.props as { options?: unknown }).options, w.state) as
      | { label: string; value: string }[]
      | undefined;
    const option = options?.find((o) => o.value === value);
    if (!option) return { ok: false, error: `"${value}" is not an option` };
    this.input({ type: "input", widget: w.id, element: key, event: "choose", value });
    this.log(`${w.id}: "${option.value}" chosen on the phone ${phone.name} (${phone.fingerprint})`);
    const by: DeviceIdentity = {
      device: "phone",
      name: phone.name,
      fingerprint: phone.fingerprint,
      key: null,
      via: "loopback",
      encrypted: true,
    };
    for (const finish of [...(this.waiters.get(w.id) ?? [])])
      finish({
        kind: "chosen",
        value: option.value,
        label: option.label,
        by,
        encryptedAndPaired: true,
        phone: true,
        ...(rev !== undefined ? { rev } : {}),
      });
    this.emit({
      kind: "choose",
      id: w.id,
      owner: w.owner,
      element: key,
      value: option.value,
      label: option.label,
      encryptedAndPaired: true,
      device: `phone ${phone.name} (${phone.fingerprint})`,
      name: phone.name,
      phone: true,
      ...(rev !== undefined ? { rev } : {}),
    });
    return { ok: true, label: option.label };
  }

  /** Log a refused connection the throttled way (the LAN listener's refusals go through it). */
  logRefusal(line: string) {
    this.refusals.line(line);
  }

  /** Stop timers, close devices, end waits. */
  close() {
    this.cancelTick?.();
    this.refusals.close();
    for (const w of this.widgets.values()) w.timer?.();
    this.shelfLive?.timer?.();
    for (const set of this.waiters.values())
      for (const finish of [...set]) finish({ kind: "aborted" });
    for (const d of this.devices) {
      d.cancelHello?.();
      d.grids?.clear();
      d.networks?.end({ ok: false, why: "dropped" });
      d.link.close(1001, "hub stopping");
    }
    this.devices.clear();
  }
}

/** Which widgets a composed shelf holds, whatever their order. */
function shelfIds(spec: WidgetSpec): string {
  const { items } = spec.elements.items!.props as { items: { id: string }[] };
  return items
    .map((i) => i.id)
    .sort()
    .join();
}

/** The process's time zone (`TZ`, else the system's) at `ms`: minutes east of UTC. */
export function localUtcOffset(ms: number): number {
  const m = -new Date(ms).getTimezoneOffset();
  return Number.isFinite(m) ? Math.max(-720, Math.min(840, Math.round(m))) : 0;
}

/** A root `since` of `{ $elapsed: <ISO time> }` in ms (when the widget's state began), if it is one. */
function elapsedFrom(since: unknown): number | undefined {
  if (typeof since !== "object" || since === null || !("$elapsed" in since)) return undefined;
  const ms = Date.parse(String((since as { $elapsed: unknown }).$elapsed));
  return Number.isFinite(ms) ? ms : undefined;
}

function rootProps(spec: WidgetSpec) {
  const root = spec.elements[spec.root]!;
  if (root.type !== "Widget") throw new Error("the root is not a Widget");
  return root.props;
}

function resolved(value: unknown, state: unknown): unknown {
  if (typeof value === "object" && value !== null && "$state" in value)
    return getPointer(state, (value as { $state: string }).$state).value;
  return value;
}

/** The `t` of a JSON message, if it has one. */
/** The frozen head of a `hello` (the lifeline), or null when it is not one. */
function parseHelloHead(text: string): HelloHead | null {
  try {
    const r = HelloHead.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Why a device of protocol version `v` is on the lifeline, and the way out, in words. */
export function versionWords(v: number): string {
  const serves = `this hub serves protocol versions ${OLDEST_FULL_VERSION} and ${PROTOCOL_VERSION}`;
  return v > PROTOCOL_VERSION
    ? `the shrimp speaks protocol version ${v}, newer than this hub (${serves}): update the hub, or take the hub's firmware on the shrimp; until then, firmware updates only`
    : `the shrimp speaks protocol version ${v}, older than ${serves}: update its firmware (openshrimp device update); until then, firmware updates only`;
}

function peekType(text: string): unknown {
  try {
    return (JSON.parse(text) as { t?: unknown } | null)?.t;
  } catch {
    return undefined;
  }
}
