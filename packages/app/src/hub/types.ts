import type { Scene } from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import type { PairingAddress } from "../qr/address.ts";

/**
 * Everything the app knows and does goes through one `HubClient`. Today a `MockHubClient` holds
 * fixtures behind it (`mock.ts`); the real link to the hub (ADR 0014, proposed: the owner role
 * on the encrypted device link) plugs in behind the same interface, so nothing here names an
 * endpoint, a message or a credential.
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
  /** The link dropped; the client tries again by itself. */
  | { kind: "lost"; retryInMs: number }
  /** The hub said no (not paired, too old): retrying will not help; `fix` says what will. */
  | { kind: "refused"; fix: string };

export interface HubInfo {
  name: string;
  version: string;
  link: LinkState;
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
  /** One line for its screen: "Pasta timer, 12:40 left", "Asks: Take the trash out". */
  showing: string;
  /** The same in a few words, for two side by side: "Pasta, 12:40 left", "Asks you". */
  brief: string;
  /** Something on its screen waits for an answer. */
  asks: boolean;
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
  /** Settled: by whom and how. An answered ask stays a moment, then leaves `asks`. */
  answered?: { value: string; by: "phone" | "shrimp"; shrimp?: string };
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
}

/** What proves the shrimp is the one in front of you: its QR code, or its six digits. */
export type PairProof = { kind: "qr"; address: PairingAddress } | { kind: "code"; code: string };

export type PairOutcome =
  | { ok: true; shrimp: Shrimp }
  /** The shrimp shows a new code at once (round 7: "Wrong code" for about 2 s). */
  | { ok: false; reason: "wrong-code"; triesLeft: number }
  /** Too many wrong codes: the shrimp pauses pairing. */
  | { ok: false; reason: "paused" }
  /** No shrimp is waiting to pair (none in pairing mode, or its window closed). */
  | { ok: false; reason: "no-shrimp" };

/** A pairing window: open while the phone is on the pairing screens. */
export interface PairingSession {
  submit(proof: PairProof): Promise<PairOutcome>;
  close(): void;
}

/** Signing in to a connection: the provider's page to open, and the hub's word when it is done. */
export interface SignInStart {
  url: string;
  site: string;
  finished: Promise<{ ok: true } | { ok: false; fix: string }>;
}

/** Transient things the hub says, for the screen reader's announcements and nothing else. */
export type HubEvent =
  | { kind: "ask-arrived"; ask: Ask }
  | { kind: "ask-settled"; ask: Ask }
  | { kind: "signed-out"; connection: Connection };

export type HubErrorCode = "unreachable" | "refused" | "not-found" | "conflict" | "timeout";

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

export interface HubClient {
  /** "mock" draws a note where the real hub would leave the app (the provider's page). */
  readonly kind: "mock" | "hub";

  readonly hub: Live<HubInfo>;
  readonly shrimps: Live<Shrimp[]>;
  /** A shrimp's screen, live; null while unknown (offline, not sent yet). */
  screen(shrimp: string): Live<ShrimpScreen | null>;
  forgetShrimp(shrimp: string): Promise<void>;

  /** Opens a pairing window: a shrimp in pairing mode starts showing its code. */
  pair(): Promise<PairingSession>;
  /** The hand-over at the end of a pairing: the hub raises the shrimp on the device. */
  handOver(shrimp: string): Promise<void>;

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
  /** Answers an ask; the first answer counts, phone or shrimp. */
  answer(ask: string, value: string): Promise<AnswerOutcome>;

  readonly settings: Live<Settings>;
  setRole(role: Role["id"], provider: string, model: string): Promise<void>;

  on(listener: (e: HubEvent) => void): () => void;
}
