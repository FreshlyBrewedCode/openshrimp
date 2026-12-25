import type { Scene } from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import type { Networks } from "./networks.ts";
import type {
  App,
  Ask,
  Connection,
  HubInfo,
  Settings,
  Shrimp,
  ShrimpScreen,
  Tool,
  ToolMode,
  Updates,
} from "./types.ts";

/**
 * The mock's sample data: round 6's, invented and neutral (no real names, addresses or
 * accounts; the repo is public). `Fixture` names a starting state for the dev route and the
 * screenshots (`?fixture=`).
 */

export const FIXTURES = [
  "one",
  "two",
  "ask",
  "two-ask",
  "busy",
  "sent",
  "live",
  "networks",
  "first-run",
] as const;
export type Fixture = (typeof FIXTURES)[number];

export const HUB_NAME = "Home hub";
/** The code the mock's shrimp shows first, and the one after a wrong code (`app.md`). */
export const FIRST_CODE = "482916";
export const NEXT_CODE = "250731";

// ---- the shrimps' screens, as widget specs the lab's renderer draws -------------------------------

type El = WidgetSpec["elements"][string];
const el = (type: string, props: Record<string, unknown> = {}, children?: string[]): El =>
  ({ type, props, ...(children ? { children } : {}) }) as El;

const spec = (props: Record<string, unknown>, children: Record<string, El>): WidgetSpec =>
  ({
    schemaVersion: 2,
    root: "widget",
    elements: { widget: el("Widget", props, Object.keys(children)), ...children },
  }) as WidgetSpec;

/** A kitchen timer counting down to `end` (ms). */
export const timerSpec = (label: string, end: number, detail: string): WidgetSpec =>
  spec(
    { status: "calm", kind: "timer" },
    {
      value: el("Value", { text: { $countdown: new Date(end).toISOString() } }),
      label: el("Label", { text: label }),
      detail: el("Detail", { text: detail }),
    },
  );

export const remindersSpec = (): WidgetSpec =>
  spec(
    { status: "calm", kind: "reminder" },
    {
      headline: el("Headline", { text: "Take the trash out" }),
      label: el("Label", { text: "Reminders" }),
      detail: el("Detail", { text: "At 19:00" }),
    },
  );

/** An ask as the device shows it: the question, who asks, the two answers. */
export const askSpec = (ask: Ask): WidgetSpec =>
  spec(
    {
      status: "needs-you",
      kind: ask.kind === "mail" ? "mail" : ask.kind === "reminder" ? "reminder" : "agent",
    },
    {
      headline: el("Headline", { text: ask.question }),
      label: el("Label", { text: ask.from }),
      choice: el("Choice", { options: ask.options }),
    },
  );

export const focus = (widget: string, surface: "black" | "orange"): Scene => ({
  profile: "square-240",
  layout: "focus",
  panes: [{ widget, size: "full", length: 240, surface }],
});

/** One widget full screen: what every mock shrimp shows. */
export const screenOf = (id: string, w: WidgetSpec, asks: boolean): ShrimpScreen => ({
  scene: focus(id, asks ? "orange" : "black"),
  widgets: { [id]: w },
});

// ---- the data -------------------------------------------------------------------------------------

export const DESK: Shrimp = {
  id: "desk",
  name: "Desk",
  where: "On your desk",
  battery: 83,
  online: true,
  showing: "Pasta timer, 12:40 left",
  brief: "Pasta, 12:40 left",
  asks: false,
};

export const SIMULATOR: Shrimp = {
  id: "sim",
  name: "Simulator",
  where: "In this browser",
  online: true,
  showing: "Reminders, 2 today",
  brief: "2 reminders today",
  asks: false,
};

export const APPS: App[] = [
  {
    id: "reminders",
    name: "Reminders",
    kind: "reminder",
    on: true,
    state: "2 today",
    next: "Next at 19:00",
    by: "Built in",
  },
  {
    id: "pomodoro",
    name: "Pomodoro",
    kind: "timer",
    on: false,
    state: "Paused",
    next: "25 min focus, 5 min break",
    by: "Made by your assistant",
  },
];

const tool = (id: string, title: string, changes: boolean, mode: ToolMode): Tool => ({
  id,
  title,
  changes,
  mode,
});

/** A connection's tools as it starts: reading runs, changing asks (the hub's default). */
export const MAIL_TOOLS: Tool[] = [
  tool("search", "Search mail", false, "runs"),
  tool("read", "Read a message", false, "runs"),
  tool("folders", "List folders", false, "runs"),
  tool("attachments", "Read attachments", false, "runs"),
  tool("draft", "Create a draft", true, "runs"),
  tool("send", "Send mail", true, "asks"),
  tool("archive", "Archive or move", true, "asks"),
  tool("delete", "Delete mail", true, "asks"),
];

export const CALENDAR_TOOLS: Tool[] = [
  tool("free", "Find free time", false, "runs"),
  tool("list", "List events", false, "runs"),
  tool("read", "Read an event", false, "runs"),
  tool("create", "Create an event", true, "asks"),
  tool("change", "Change an event", true, "asks"),
  tool("delete", "Delete an event", true, "asks"),
];

export const connections = (mail: boolean): Connection[] => [
  {
    id: "mail",
    name: "Mail",
    kind: "mail",
    what: "Read, search and send",
    state: mail ? "connected" : "available",
    tools: mail ? MAIL_TOOLS.map((t) => ({ ...t })) : [],
    signIn: {
      site: "mail.example.com",
      defaults: "Reading runs by itself. Sending and deleting ask you first.",
    },
  },
  {
    id: "calendar",
    name: "Calendar",
    kind: "calendar",
    what: "Events and free time",
    state: "connected",
    tools: CALENDAR_TOOLS.map((t) => ({ ...t })),
    signIn: {
      site: "calendar.example.com",
      defaults: "Reading runs by itself. Adding and changing events ask you first.",
    },
  },
  {
    id: "tasks",
    name: "Tasks",
    kind: "list",
    what: "Lists and to-dos",
    state: "available",
    tools: [],
    signIn: {
      site: "tasks.example.com",
      defaults: "Reading runs by itself. Adding and ticking off ask you first.",
    },
  },
  {
    id: "files",
    name: "Files",
    kind: "files",
    what: "Find and read documents",
    state: "available",
    tools: [],
    signIn: {
      site: "files.example.com",
      defaults: "Finding and reading run by themselves. Changing a file asks you first.",
    },
  },
];

/** What a tool gets after signing in, by connection. */
export const TOOLS_OF: Record<string, Tool[]> = {
  mail: MAIL_TOOLS,
  calendar: CALENDAR_TOOLS,
  tasks: [
    tool("lists", "Read your lists", false, "runs"),
    tool("add", "Add a to-do", true, "asks"),
    tool("done", "Tick off a to-do", true, "asks"),
  ],
  files: [
    tool("find", "Find a document", false, "runs"),
    tool("read", "Read a document", false, "runs"),
    tool("change", "Change a document", true, "asks"),
  ],
};

export const SETTINGS: Settings = {
  playback: { enabled: false, language: "de", voice: "thorsten", ready: true },
  roles: [
    {
      id: "assistant",
      title: "The assistant",
      what: "The one you talk to",
      provider: "Claude Code",
      via: "ACP",
      model: "Sonnet",
      choices: [{ provider: "Claude Code", via: "ACP", models: ["Sonnet", "Opus", "Haiku"] }],
    },
    {
      id: "cheap",
      title: "The cheap model",
      what: "Headlines and short rewrites",
      provider: "Local model",
      via: "OpenAI-compatible API",
      model: "llama3.2 3B",
      address: "localhost:11434",
      choices: [
        {
          provider: "Local model",
          via: "OpenAI-compatible API",
          models: ["llama3.2 3B", "qwen2.5 7B"],
        },
        { provider: "Claude Code", via: "ACP", models: ["Haiku"] },
      ],
    },
  ],
  secrets: {
    store: "systemd-creds",
    bound: "host key",
    strongest: true,
    others: ["Encrypted file"],
  },
  leaves: "What you say goes to Claude Code. Audio never leaves.",
  headlines: {
    source: "first-line",
    isDefault: true,
    style: "",
    styleMax: 300,
    sources: [
      {
        id: "off",
        label: "Off",
        words:
          "Nothing of your prompt leaves the session, not even its first line. A session's own title, a headline command's line and Claude's questions still show; a long title still goes to the cheap model to be shortened.",
      },
      {
        id: "first-line",
        label: "First line",
        words:
          "Only the headline leaves the session: its title or your prompt's first line, at most 40 characters. A longer one than 28 goes to your cheap model's API at localhost:11434 to be shortened.",
      },
      {
        id: "prompt",
        label: "Whole prompt",
        words:
          "Your whole prompt, up to 8,000 characters, goes to your cheap model's API at localhost:11434, which writes the headline from it. Your hub uses it for that and keeps it nowhere.",
      },
    ],
  },
};

/** The asks the fixtures start with or the mock brings in. */
export const ASKS = {
  send: (at: number): Ask => ({
    id: "ask-send",
    from: "Mail",
    kind: "mail",
    question: "Send mail to Robin?",
    on: ["Desk"],
    at,
    options: [
      { label: "No", value: "no" },
      { label: "Yes", value: "yes" },
    ],
    detail: {
      fields: [
        { label: "To", value: "robin@example.com" },
        { label: "Subject", value: "Dinner on Friday" },
      ],
      body: "Hi Robin, Friday at seven works for me. I'll bring dessert. Should I book the table, or will you?",
      note: "Written by your assistant · 3 lines",
    },
  }),
  trash: (at: number): Ask => ({
    id: "ask-trash",
    from: "Reminders",
    kind: "reminder",
    question: "Take the trash out",
    on: ["Simulator"],
    at,
    options: [
      { label: "Later", value: "later" },
      { label: "Done", value: "done" },
    ],
    detail: { body: "Your reminder for 19:00. Later asks again in 15 minutes." },
  }),
  /** The agent asks to loosen an approval: an ordinary ask (#104). */
  archive: (at: number): Ask => ({
    id: "ask-archive",
    from: "Mail",
    kind: "mail",
    question: "Let “Archive or move” run without asking?",
    on: ["Desk"],
    at,
    options: [
      { label: "No", value: "no" },
      { label: "Yes", value: "yes" },
    ],
    detail: {
      body: "Your assistant asks to archive and move mail without asking you first each time. You can set it back to Asks under Connections, Mail.",
      note: "Asked by your assistant",
    },
    loosening: { connection: "mail", tool: "archive" },
  }),
};

// ---- updates (round 10, moment 8; #270) ------------------------------------------------------------

/**
 * The update moments the mock starts in (`?updates=`): `current` (up to date), `ask` (the
 * question), `later` (Later was said: asked again tomorrow), `hub` (the hub's own step),
 * `restarting` (the hub restarts: the link drops), `not-back` (the hub went away for its update
 * seven minutes ago and has not come back),
 * `updating` (a shrimp counts, another waits), `done`, `waiting` (done but for one shrimp),
 * `went-back` (a shrimp went back, the rest not started), `off` (a hub from a checkout: it does
 * not update itself).
 */
export const UPDATE_STATES = [
  "current",
  "ask",
  "later",
  "hub",
  "restarting",
  "not-back",
  "updating",
  "done",
  "waiting",
  "went-back",
  "off",
] as const;
export type UpdateFixture = (typeof UPDATE_STATES)[number];

/** The second shrimp of round 10's board: on a battery, below the power rule. */
export const BEDSIDE: Shrimp = {
  id: "bedside",
  name: "Bedside",
  where: "By your bed",
  battery: 34,
  online: true,
  showing: "Clock, 12:40",
  brief: "12:40",
  asks: false,
};

export const OLD = "0.2.0";
export const NEW = "0.3.0";
const OLD_HASH = "9e41a07";
const NEW_HASH = "5c25cc2";

/** The hub's version and every shrimp's firmware in this moment. */
export function updateVersions(f: UpdateFixture): {
  hub: string;
  firmware: Record<string, Shrimp["firmware"]>;
} {
  const hubNew = ["updating", "done", "waiting", "went-back"].includes(f);
  const deskNew = f === "done" || f === "waiting";
  return {
    hub: hubNew ? NEW : OLD,
    firmware: {
      desk: {
        version: deskNew ? NEW : OLD,
        hash: deskNew ? NEW_HASH : OLD_HASH,
      },
      bedside: {
        version: f === "done" ? NEW : OLD,
        hash: f === "done" ? NEW_HASH : OLD_HASH,
      },
      sim: { version: "lab", hash: null },
    },
  };
}

const SETTINGS_OF: Updates["settings"] = {
  check: true,
  at: "03:00",
  atDefault: false,
  channel: "stable",
  automatic: false,
};

export const CHANNELS: Updates["channels"] = [
  {
    id: "stable",
    words: "Releases only: tested, and signed by the project's release keys.",
  },
  {
    id: "prerelease",
    words: "Every change to the main branch, before it is a release. Newer, and sometimes broken.",
  },
];

/** The link in a moment: away since the hub went to restart (`not-back`: seven minutes ago). */
export function updateLink(f: UpdateFixture, now: number): HubInfo["link"] {
  if (f === "restarting") return { kind: "lost", retryInMs: 2000, since: now - 20_000 };
  if (f === "not-back") return { kind: "lost", retryInMs: 2000, since: now - 7 * 60_000 };
  return { kind: "connected" };
}

/** The `updates` of a moment, at `now`. */
export function updatesFixture(f: UpdateFixture, now: number): Updates {
  const v = updateVersions(f);
  const checked = now - 3 * 3600_000;
  const base: Updates = {
    version: v.hub,
    can: { ok: true, text: "This hub updates itself." },
    settings: { ...SETTINGS_OF },
    channels: CHANNELS,
    zone: "UTC",
    checking: false,
    last: {
      at: checked,
      ok: true,
      text: `Up to date: ${v.hub} is the newest on the stable channel.`,
    },
    summary: `Up to date: ${v.hub} is the newest on the stable channel.`,
    question: null,
    later: null,
    run: null,
    held: null,
    rest: null,
  };
  const run = (
    phase: NonNullable<Updates["run"]>["phase"],
    hub: NonNullable<Updates["run"]>["hub"],
    shrimps: NonNullable<Updates["run"]>["shrimps"],
    text: string,
    ended: number | null = null,
  ): Updates["run"] => ({
    id: "run-1",
    version: NEW,
    from: OLD,
    by: "owner",
    started: now - 4 * 60_000,
    ended,
    phase,
    hub,
    shrimps,
    text,
  });
  const queued = (name: string) => ({
    name,
    step: "queued" as const,
    text: "waits its turn",
  });
  const below = {
    name: "Bedside",
    step: "waiting" as const,
    text: "on a battery at 34 %: it updates once it is on the cable",
  };
  switch (f) {
    case "current":
      return base;
    case "off":
      return {
        ...base,
        can: {
          ok: false,
          text: "This hub runs from a git checkout: update it your way, then openshrimp device update updates a shrimp.",
        },
      };
    case "ask":
      return {
        ...base,
        last: {
          at: checked,
          ok: true,
          text: `Update available: ${NEW}. One Yes updates the hub, then every shrimp.`,
        },
        summary: `Update available: ${NEW}. One Yes updates the hub, then every shrimp.`,
        question: {
          version: NEW,
          scope: { hub: true, shrimps: ["Desk", "Bedside"] },
          text: `Update to ${NEW}? · hub + 2 shrimps`,
        },
      };
    case "hub":
      return {
        ...base,
        run: run(
          "hub",
          "installing",
          [queued("Desk"), queued("Bedside")],
          `Installing ${NEW} beside ${OLD}.`,
        ),
      };
    case "later":
      return {
        ...base,
        last: {
          at: checked,
          ok: true,
          text: `Update available: ${NEW}. One Yes updates the hub, then every shrimp.`,
        },
        summary: `Update available: ${NEW}. One Yes updates the hub, then every shrimp.`,
        later: { version: NEW, until: now + 14 * 3600_000 },
      };
    case "restarting":
    case "not-back":
      return {
        ...base,
        version: OLD,
        run: run(
          "restarting",
          "restarting",
          [queued("Desk"), queued("Bedside")],
          `The hub restarts into ${NEW}.`,
        ),
      };
    case "updating":
      return {
        ...base,
        run: run(
          "shrimps",
          "updated",
          [{ name: "Desk", step: "updating", text: "counts", percent: 42 }, below],
          `Updating Desk to ${NEW}.`,
        ),
      };
    case "done":
      return {
        ...base,
        run: run(
          "done",
          "updated",
          [
            { name: "Desk", step: "updated", text: `now on ${NEW}` },
            { name: "Bedside", step: "updated", text: `now on ${NEW}` },
          ],
          `Updated to ${NEW}: the hub and 2 shrimps.`,
          now - 30_000,
        ),
      };
    case "waiting":
      return {
        ...base,
        run: run(
          "waiting",
          "updated",
          [{ name: "Desk", step: "updated", text: `now on ${NEW}` }, below],
          `Updated to ${NEW}; Bedside waits for power.`,
        ),
      };
    case "went-back":
      return {
        ...base,
        run: run(
          "stopped",
          "updated",
          [
            {
              name: "Desk",
              step: "rolled-back",
              text: `${NEW} lost the hub after its restart, so Desk went back to ${OLD}`,
            },
            {
              name: "Bedside",
              step: "not-started",
              text: "not started: Desk went back",
            },
          ],
          `Stopped: Desk went back to ${OLD}. Bedside was not started.`,
          now - 2 * 60_000,
        ),
        rest: {
          version: NEW,
          shrimps: ["Bedside"],
          text: `Bedside is still on ${OLD}: openshrimp update install ${NEW} updates it.`,
        },
      };
  }
}

// ---- networks (#383) --------------------------------------------------------------------------------

/** What `?networks=` takes, comma-separated: what Desk has saved, and how its remote access is. */
export const NETWORK_FLAGS = [
  "one",
  "full",
  "fail",
  "offline",
  "hub",
  "waiting",
  "login",
  "connecting",
  "lan",
  "away",
  "error",
] as const;
export type NetworkFlag = (typeof NETWORK_FLAGS)[number];

const saved = (ssid: string, secured = true) => ({ ssid, current: false, secured });

/** Desk: a board that can sign in to Tailscale. */
export function networksFixture(flags: readonly NetworkFlag[]): Networks {
  const has = (f: NetworkFlag) => flags.includes(f);
  const state =
    (["waiting", "login", "connecting", "error"] as const).find(has) ??
    (has("lan") || has("away") ? "connected" : "off");
  const others = [saved("Workshop"), saved("Library guest", false)];
  if (has("full"))
    others.push(
      ...["Studio", "Garden shed", "Phone hotspot", "Upstairs", "Allotment"].map((n) => saved(n)),
    );
  return {
    wifi: [{ ssid: "Home", current: true, secured: true }, ...(has("one") ? [] : others)],
    tailnet: {
      supported: true,
      enabled: state !== "off",
      state,
      route: has("away") ? "tailnet" : "lan",
    },
    remoteAvailable: !has("hub"),
  };
}

/** Bedside: a board with Wi-Fi only. */
export const wifiOnly = (): Networks => ({
  wifi: [{ ssid: "Home", current: true, secured: true }, saved("Workshop")],
  tailnet: { supported: false, enabled: false, state: "off", route: "lan" },
  remoteAvailable: true,
});
