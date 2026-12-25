import type {
  HeadlinesState,
  OwnerResults,
  PageOpenResult,
  PagesState,
  PageUpdateResult,
  PageView,
  PlaybackState,
  Scene,
} from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import type { PairingAddress } from "../qr/address.ts";
import type { NetworkAction, Networks } from "./networks.ts";

/**
 * Everything the app knows and does goes through one `HubClient`: the real one (`real.ts`, the
 * owner role on the encrypted device link, ADR 0014) when a hub serves the app, a
 * `MockHubClient` (`mock.ts`, fixtures) for development, screenshots and tests. Nothing here
 * names an endpoint, a message or a credential.
 *
 * The shape follows what a link gives: state the hub pushes (each `Live` is a value with
 * subscribers, fed by the hub's events), requests that answer once (each method is async), and
 * failures as `HubError`s whose `fix` is a sentence a person can act on.
 */

/** A value that changes, with subscribers: what React's `useSyncExternalStore` takes. */
export interface Live<T> {
  get(): T;
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** How the app stands with its hub. */
export type LinkState =
  | { kind: "connecting" }
  | { kind: "connected" }
  /**
   * The link dropped; the client tries again by itself. `since`: when it dropped (ms), from the
   * last time it was up.
   */
  | { kind: "lost"; retryInMs: number; since?: number }
  /**
   * The hub said no for good: retrying will not help; `fix` says what will. `removed`: this
   * phone is not (or no longer) paired with the hub; `version`: the app and the hub don't match.
   */
  | { kind: "refused"; fix: string; reason?: "removed" | "version" | "other" };

export interface HubInfo {
  name: string;
  version: string;
  link: LinkState;
  /** This phone's name on the hub (the real link; the mock has none). */
  phone?: string;
}

/**
 * Notifications for questions and pages on this phone. `can`: `yes`, or why not here:
 * `install` (an iPhone's Safari tab: only the app on the Home Screen gets them), `unsupported`
 * (this browser), `blocked` (the permission was refused: the phone's settings give it back),
 * `hub` (the hub doesn't offer them: an older hub, or one without a data folder or secret store).
 */
export interface Notifications {
  /** The hub's revision for this subscription, when supported. */
  rev?: string;
  can: "yes" | "install" | "unsupported" | "blocked" | "hub";
  /** Whether questions notify. */
  on: boolean;
  /** Whether sent pages notify. Absent on a hub with question notifications only. */
  pages?: boolean;
  /** Shared by questions (asker and headline) and pages (title only). */
  preview: boolean;
  /**
   * They were on, and this app turned them off: the browser's subscription was made with a key
   * the hub no longer has (its push key was lost or replaced), and a new one needs a press.
   */
  lapsed?: boolean;
}

/** A paired shrimp. `showing` is the hub's one line for what is on its screen. */
export interface Shrimp {
  id: string;
  name: string;
  /** Where it is ("On your desk", "In this browser"). */
  where: string;
  /** Percent, when it runs on a battery. */
  battery?: number;
  online: boolean;
  /** Connected for updates only (it speaks another protocol version than the hub). */
  updatesOnly?: boolean;
  /** One line for its screen: "Pasta timer, 12:40 left", "Asks: Take the trash out". */
  showing: string;
  /** The same in a few words, for two side by side: "Pasta, 12:40 left", "Asks you". */
  brief: string;
  /** Something on its screen waits for an answer. */
  asks: boolean;
  /** The firmware it runs (its version, and its image's short hash), when the hub knows it. */
  firmware?: { version: string; hash: string | null };
  /** Its networks can be managed now (#383): it is online, encrypted, and its firmware can. */
  networks?: true;
}

/** The hub's own updates and the system update (round 10, moment 8; #270). */
export type UpdateChannel = "stable" | "prerelease";

/** Where a system update is: the hub's step, the shrimps' turn, waiting, or how it ended. */
export type UpdatePhase =
  | "hub"
  | "restarting"
  | "shrimps"
  | "waiting"
  | "done"
  | "stopped"
  | "went-back"
  | "failed"
  | "cancelled"
  | "replaced";

export type UpdateShrimpStep =
  | "queued"
  | "updating"
  | "waiting"
  | "updated"
  | "current"
  | "failed"
  | "rolled-back"
  | "not-started"
  | "skipped";

export type UpdateHubStep =
  | "staging"
  | "installing"
  | "restarting"
  | "on-trial"
  | "updated"
  | "went-back"
  | "failed"
  | "skipped";

export interface UpdateRun {
  id: string;
  version: string;
  /** The hub's version when it started. */
  from: string;
  by: "owner" | "automatic";
  started: number;
  /** When it ended (ms); null while it runs. */
  ended: number | null;
  phase: UpdatePhase;
  hub: UpdateHubStep;
  /** One per shrimp, in the order they go; `percent` while one is being updated. */
  shrimps: {
    name: string;
    step: UpdateShrimpStep;
    text: string;
    percent?: number;
  }[];
  /** Where it is, in one sentence (the hub's). */
  text: string;
}

export interface Updates {
  /** What the hub runs. */
  version: string;
  /** This hub updates itself (a release install under its launcher); else `can` says why not. */
  can: { ok: boolean; text: string };
  settings: {
    /** The daily check is on. */
    check: boolean;
    /** Its time, `hh:mm` in the hub's time zone. */
    at: string;
    atDefault: boolean;
    channel: UpdateChannel;
    /** Install a new release at the check's time without asking (off by default). */
    automatic: boolean;
  };
  /** What each channel means, one sentence each. */
  channels: { id: UpdateChannel; words: string }[];
  /** The hub's time zone (IANA), when it says it. */
  zone?: string;
  checking: boolean;
  /** The last check: when, whether it reached an answer, and that answer in one line. */
  last: { at: number; ok: boolean; text: string } | null;
  /** The whole in one sentence. */
  summary: string;
  /** The question: a newer release one Yes installs, the hub first, then the shrimps named. */
  question: {
    version: string;
    scope: { hub: boolean; shrimps: string[] };
    text: string;
  } | null;
  /** Later was said for `version`: asked again at `until`. */
  later: { version: string; until: number } | null;
  /** The run under way, or the last one. */
  run: UpdateRun | null;
  /** The newest release is held back here (it went back or failed). */
  held: { version: string; text: string } | null;
  /** The last run left shrimps behind on the hub's version: a Yes for it updates them. */
  rest: { version: string; shrimps: string[]; text: string } | null;
}

export interface UpdateSettingsPatch {
  check?: boolean;
  /** `hh:mm`, or null for the hub's default. */
  at?: string | null;
  channel?: UpdateChannel;
  automatic?: boolean;
}

/** A shrimp's screen as the device draws it: a scene and the widget specs it names. */
export interface ShrimpScreen {
  scene: Scene;
  widgets: Record<string, WidgetSpec>;
}

/** The kind icons the app draws (the device's kinds and the phone's own). */
export type IconKind =
  | "agent"
  | "app"
  | "calendar"
  | "device"
  | "page"
  | "files"
  | "home"
  | "list"
  | "mail"
  | "plug"
  | "reminder"
  | "settings"
  | "timer";

export interface App {
  id: string;
  name: string;
  kind: IconKind;
  on: boolean;
  /** "2 today", "Paused". */
  state: string;
  /** "Next at 19:00", "25 min focus, 5 min break". */
  next: string;
  /** "Built in", "Made by your assistant". */
  by: string;
}

/** A tool either runs without asking or asks first. */
export type ToolMode = "runs" | "asks";

export interface Tool {
  /** The tool's name on the server (stable). */
  id: string;
  /** What a person reads: "Archive or move". */
  title: string;
  /** Only reads, or changes things: the two panes of the approvals screen. */
  changes: boolean;
  mode: ToolMode;
  /** The agent asked to let it run without asking: the id of that ask. */
  request?: string;
}

/**
 * A connection: something the shrimp may reach. `available` is not added yet; `signed-out`
 * was connected and needs signing in again.
 */
export type ConnectionState = "available" | "connected" | "signed-out";

export interface Connection {
  id: string;
  name: string;
  kind: IconKind;
  /** What it is for ("Read, search and send"). */
  what: string;
  state: ConnectionState;
  /** In the server's own order; empty until connected. */
  tools: Tool[];
  /** What signing in means, for the sheet that explains it before leaving to the provider. */
  signIn: {
    /** Where you sign in: "mail.example.com". */
    site: string;
    /** "Reading runs by itself. Sending and deleting ask you first." */
    defaults: string;
  };
  /**
   * How it signs in: `oauth` (at the provider, from the phone), `secret` (a key entered at the
   * hub's computer: the phone can't yet), `none`. Absent: `oauth` (the mock's).
   */
  auth?: "none" | "secret" | "oauth";
  /** Why it can't be used now ("the server did not answer"). */
  problem?: string;
}

export interface AskOption {
  label: string;
  value: string;
}

/**
 * What an ask may carry beyond its question: text only (the ADR's rule for untrusted content:
 * no markup, no links that act, no remote images).
 */
export interface AskDetail {
  fields?: { label: string; value: string }[];
  body?: string;
  note?: string;
}

/** Something that waits for the person: on the phone and on the shrimps that show it. */
export interface Ask {
  id: string;
  /** Who asks: "Mail", "Reminders". */
  from: string;
  /**
   * The question alone in plain words (the hub's composed headline): the ask's title. Absent
   * from an older hub: `question` is the title. Text only.
   */
  headline?: string;
  kind: IconKind;
  question: string;
  /** The shrimps that show it too, by name. */
  on: string[];
  /** When it came (ms since the epoch, the hub's clock). */
  at: number;
  /** No-side first, yes-side last (the right one, where the device answers yes). */
  options: [AskOption, AskOption];
  detail?: AskDetail;
  /** An agent asked to loosen an approval: this ask is that request. */
  loosening?: { connection: string; tool: string };
  /**
   * The ask's revision as the hub sent it; `answer` names it, so a question replaced meanwhile
   * is never answered blind. Absent from a hub before talk ownership (the answer then names none).
   */
  rev?: number;
  /** Settled: by whom and how. An answered ask stays a moment, then leaves `asks`. */
  answered?: { value: string; by: "phone" | "shrimp" | "hub"; shrimp?: string };
}

/** The answer counted, or a shrimp's came first. */
export type AnswerOutcome =
  | { counted: true }
  | { counted: false; by: string; value: string; label: string };

/** The provider and the model of one role (ADR 0012), among those set up at the hub. */
export interface Role {
  id: "assistant" | "cheap";
  /** "The assistant", "The cheap model". */
  title: string;
  what: string;
  provider: string;
  /** "ACP", "OpenAI-compatible API". */
  via: string;
  model: string;
  /** Where it runs, when it is an address ("localhost:11434"). */
  address?: string;
  choices: { provider: string; via: string; models: string[] }[];
}

/** The secret store's line (ADR 0013): what keeps the credentials, and how strongly. */
export interface SecretStoreLine {
  store: string;
  /** "host key". */
  bound: string;
  strongest: boolean;
  /** The other choices the hub knows, for the explanation. */
  others: string[];
}

export interface Settings {
  roles: Role[];
  secrets: SecretStoreLine;
  /** One sentence: what leaves the hub. */
  leaves: string;
  /** Agent headlines (#213); absent from a hub that can't change them from here. */
  headlines?: Headlines;
  /** Spoken replies; absent from a hub without them. */
  playback?: PlaybackState;
}

/** What the person chooses of spoken replies (`ready` is the hub's word). */
export type PlaybackChoice = Omit<PlaybackState, "ready">;

/** Where agent headlines come from and the owner's style, with what each source sends (#213). */
export type Headlines = HeadlinesState;
export type HeadlineSource = HeadlinesState["source"];

/** What proves the shrimp is the one in front of you: its QR code, or its six digits. */
export type PairProof = { kind: "qr"; address: PairingAddress } | { kind: "code"; code: string };

export type PairOutcome =
  | { ok: true; shrimp: Shrimp }
  /** The shrimp shows a new code at once (round 7: "Wrong code" for about 2 s). */
  | { ok: false; reason: "wrong-code"; triesLeft: number }
  /** Too many wrong codes: the shrimp pauses pairing. */
  | { ok: false; reason: "paused" }
  /** No shrimp is waiting to pair (none in pairing mode, or its window closed). */
  | { ok: false; reason: "no-shrimp" }
  /** The hub's pairing window closed (it ran out, or was closed at the hub): a new one opens next time. */
  | { ok: false; reason: "closed" };

/** A pairing window: open while the phone is on the pairing screens. */
export interface PairingSession {
  submit(proof: PairProof): Promise<PairOutcome>;
  close(): void;
  /** The hub closed this window (it ran out): the next pairing opens a new one. */
  isClosed?(): boolean;
}

/**
 * Signing in to a connection: the provider's page to open, and the hub's word when it is done.
 * The provider sends the browser back to `redirect`; when that is the hub's own loopback address
 * (as today) the phone can't load it, so the person pastes the address the browser ended on
 * (`finish`). A redirect to an address of the app's is caught by the app (`sign-in.ts`).
 */
export interface SignInStart {
  url: string;
  site: string;
  /** Where the provider sends the browser back. */
  redirect?: string;
  /** Hand the hub the address the browser ended on (never stored). */
  finish?(address: string): Promise<{ ok: true } | { ok: false; fix: string }>;
  /** Give up on this sign-in (leaving the sheet). */
  cancel?(): void;
  finished: Promise<{ ok: true } | { ok: false; fix: string }>;
}

/** Transient things the hub says, for the screen reader's announcements and nothing else. */
export type HubEvent =
  | { kind: "ask-arrived"; ask: Ask }
  | { kind: "ask-settled"; ask: Ask }
  | { kind: "signed-out"; connection: Connection }
  /** The hub's pairing window closed by itself (five minutes, or closed at the hub). */
  | { kind: "pairing-closed"; session: string };

export type HubErrorCode =
  | "unreachable"
  | "refused"
  | "not-found"
  | "conflict"
  | "timeout"
  | "invalid"
  /** The link is down: refused here, never queued. */
  | "not-connected"
  /** This hub doesn't know the request (an older hub): the app hides the feature. */
  | "unknown";

/** A request that failed; `fix` is the sentence the screen shows. */
export class HubError extends Error {
  constructor(
    readonly code: HubErrorCode,
    readonly fix: string,
  ) {
    super(fix);
    this.name = "HubError";
  }
}

export type Inbox = PagesState | "unsupported" | null;

/** A new object per welcome that offers live parts. Keep the clock correction with the view. */
export type PageSession = { offsetMs: number };
export type RowEdit = OwnerResults["page-set-row"];

export interface HubClient {
  /** "mock" draws a note where the real hub would leave the app (the provider's page). */
  readonly kind: "mock" | "hub";
  /** The hub knows this request (an older hub may not): the screens hide what it lacks. */
  can?(op: string): boolean;

  readonly hub: Live<HubInfo>;
  readonly shrimps: Live<Shrimp[]>;
  /**
   * A shrimp's screen, live; null while unknown (offline, not sent yet). The real client asks
   * the hub for it only while someone listens and the app is in front.
   */
  screen(shrimp: string): Live<ShrimpScreen | null>;
  forgetShrimp(shrimp: string): Promise<void>;
  /** The shrimp's networks as its board last answered; null until asked. In memory only. */
  networks(shrimp: string): Live<Networks | null>;
  /**
   * Asks the board (`list`) or changes something on it; `networks` then has its answer. Sent once
   * and never again by itself: a change with no answer may still have been made.
   */
  changeNetworks(shrimp: string, action: NetworkAction): Promise<void>;

  /** Opens a pairing window: a shrimp in pairing mode starts showing its code. */
  pair(): Promise<PairingSession>;
  /** The hand-over at the end of a pairing: the hub raises the shrimp on the device. */
  handOver(shrimp: string): Promise<void>;

  /** Newest first. Null until a snapshot, unsupported on older hubs. */
  readonly pages: Live<Inbox>;
  openPage(pageId: string): Promise<PageOpenResult>;
  readonly pageSession: PageSession | null;
  readonly livePage: Live<PageView | null>;
  watchPage(pageId: string): Promise<PageView>;
  unwatchPage(pageId: string, watchId: string): void;
  setPageRow(edit: RowEdit): Promise<void>;
  readPage(pageId: string): Promise<PageUpdateResult>;
  keepPage(pageId: string, kept: boolean): Promise<PageUpdateResult>;

  readonly apps: Live<App[]>;
  setAppOn(app: string, on: boolean): Promise<void>;

  /** Connections in a fixed order: connected or not. */
  readonly connections: Live<Connection[]>;
  /** Starts signing in (adding a connection, or again after `signed-out`). */
  signIn(connection: string): Promise<SignInStart>;
  /**
   * Sets a tool to run or ask. Both apply at once (a paired phone is trusted, #104); the app
   * offers the undo, which is this call with the mode before.
   */
  setApproval(connection: string, tool: string, mode: ToolMode): Promise<void>;

  /** Open asks, the newest first. */
  readonly asks: Live<Ask[]>;
  /**
   * Answers an ask; the first answer counts, phone or shrimp. `rev`: the ask's `rev` as shown
   * (a stale one is refused with `conflict`; a Yes without one never approves an outside action).
   */
  answer(ask: string, value: string, rev?: number): Promise<AnswerOutcome>;

  readonly settings: Live<Settings>;
  setRole(role: Role["id"], provider: string, model: string): Promise<void>;
  /**
   * Changes where headlines come from and/or the style (only those given; "" removes the style).
   * Resolves to when the hub takes it: `now`, or `restart`.
   */
  setHeadlines(patch: { source?: HeadlineSource; style?: string }): Promise<"now" | "restart">;

  /** Spoken replies: the whole choice; it applies at once. */
  setPlayback(choice: PlaybackChoice): Promise<void>;

  /** Notifications for questions and pages on this phone. */
  readonly notifications: Live<Notifications>;
  /**
   * Turn them on (or change `preview`), or off. Turning on asks the browser's permission: call it
   * straight from the press (iOS asks only inside one).
   */
  setNotifications(on: boolean, preview: boolean, pages?: boolean): Promise<void>;
  /** One notification now, to this phone: whether it went out, in words. */
  testNotification(): Promise<{ ok: boolean; text: string }>;
  /** The Notifications screen opened: get ready, so a press waits for less (the hub's key). */
  prepareNotifications?(): void;

  /** The updates (round 10, moment 8): null until the hub said them, or a hub without them. */
  readonly updates: Live<Updates | null>;
  /** "Check now": the hub looks for a release; its answer in words. */
  checkUpdates(): Promise<{ ok: boolean; text: string }>;
  /** Changes the update settings (only those given); what the hub said about it. */
  setUpdateSettings(patch: UpdateSettingsPatch): Promise<string>;
  /** The Yes: the hub first, then every shrimp. `version` is the one shown. */
  startUpdate(version: string): Promise<string>;
  /** Later: the question comes back tomorrow. */
  laterUpdate(version: string): Promise<string>;
  /** Stops a system update: the shrimps not started are not started. */
  cancelUpdate(): Promise<string>;

  on(listener: (e: HubEvent) => void): () => void;
}
