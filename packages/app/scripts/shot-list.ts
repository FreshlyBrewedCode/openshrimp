// The screens the screenshots take (shots.ts) and the boards show (boards.ts): a fixture, a
// route, and the taps that lead to a state.

export interface Shot {
  name: string;
  /** What the board's caption says. */
  caption: string;
  fixture?: string;
  /** The `networks` fixture's flags (`?networks=`). */
  networks?: string;
  route: string;
  /** JavaScript run in the page after it loads (awaited). */
  steps?: string;
  /** Wait after the steps (ms). */
  wait?: number;
  width?: number;
  /** The page's root font size, for the larger-text check. */
  rootFont?: number;
}

const tap = (sel: string, text?: string) =>
  `{ const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `e.textContent.trim() === ${JSON.stringify(text)}` : "true"}); if (!el) throw new Error("no " + ${JSON.stringify(`${sel} ${text ?? ""}`)}); el.click(); }`;
const type = (value: string) =>
  `{ const i = document.querySelector('.code-input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); }`;
export const sleep = (ms: number) => `await new Promise((r) => setTimeout(r, ${ms}));`;

/** A shrimp's networks (#383). */
function networkShots(): Shot[] {
  const at = (name: string, caption: string, networks = "", o: Partial<Shot> = {}): Shot => ({
    name: `networks${name}`,
    caption,
    fixture: "networks",
    networks,
    route: "/shrimps/desk/networks",
    ...o,
  });
  const put = (sel: string, value: string) =>
    `{ const i = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); }`;
  const filled = put("#wifi-name", "Cabin") + put('input[aria-label="Password"]', "correct horse");
  const choose = (label: string) => tap("dialog .seg label, .seg label", label);
  const row = `document.querySelector('button[aria-label^="Workshop"]').click(); ${sleep(200)}`;
  const bottom = `scrollTo(0, 9999);`;
  const add = { route: "/shrimps/desk/networks/add" };
  const remote = (step: string) => ({ route: `/shrimps/desk/networks/remote/${step}` });
  return [
    at("-shrimp", "A shrimp's page leads to its networks", "", { route: "/shrimps/desk" }),
    at("", "Its networks"),
    at("-full", "Eight are full", "full"),
    at("-remote-off", "Remote access, off", "one"),
    at("-hub", "The hub isn't set up for it", "one,hub"),
    at("-login", "The code waits on the shrimp", "one,login"),
    at("-connecting", "Signed in", "one,connecting"),
    at("-lan", "On, at home", "one,lan"),
    at("-away", "On, in use", "one,away"),
    at("-error", "Tailscale did not connect", "one,error"),
    at("-wifi-only", "A board with Wi-Fi only", "", { route: "/shrimps/bedside/networks" }),
    at("-fail", "The shrimp did not answer", "fail"),
    at("-offline", "The shrimp is offline", "offline"),
    at("-lost", "The link is down", "", { steps: "window.__mock.dropLink(60000);" }),
    at("-add", "Add a network", "", add),
    at("-add-filled", "Its password, as dots", "", { ...add, steps: filled }),
    at("-add-open", "Open, as a choice", "", {
      ...add,
      steps: put("#wifi-name", "Cafe") + choose("Open"),
    }),
    at("-add-current", "The network it is on is refused", "", {
      ...add,
      steps: put("#wifi-name", "Home"),
    }),
    at("-saved", "A saved network", "", { steps: row }),
    at("-forget", "Forget it", "", { steps: row + tap("dialog .key", "Forget") }),
    at("-remote-on", "Turn it on", "", remote("on")),
    at("-remote-turn-off", "Turn it off while it is in use", "away", remote("off")),
    at("-remote-remove", "Remove its sign-in", "lan", remote("remove")),
    ...["", "-add"].map((n) => ({
      ...at(n, "Narrow, larger text", "login", n ? { ...add, steps: filled } : { steps: bottom }),
      name: `check-networks${n}`,
      width: 360,
      rootFont: 20,
    })),
    {
      ...at("", "Narrow, larger text", "login", { ...remote("on"), steps: bottom }),
      name: "check-networks-on",
      width: 360,
      rootFont: 20,
    },
  ];
}

export const SHOTS_LIST: Shot[] = [
  { name: "home-one", caption: "Home, one shrimp, calm", fixture: "one", route: "/" },
  { name: "home-two", caption: "Home, two shrimps, calm", fixture: "two", route: "/" },
  { name: "home-ask", caption: "Home, one shrimp, an ask", fixture: "ask", route: "/" },
  { name: "home-two-ask", caption: "Home, two shrimps, an ask", fixture: "two-ask", route: "/" },
  { name: "home-busy", caption: "Home: two asks, a sign-in to redo", fixture: "busy", route: "/" },
  { name: "ask", caption: "An ask, opened", fixture: "ask", route: "/asks/ask-send" },
  {
    name: "ask-yes",
    caption: "Yes, on the phone (held a second)",
    fixture: "ask",
    route: "/asks/ask-send",
    steps: tap(".strip .key", "Yes"),
    wait: 300,
  },
  {
    name: "ask-offline",
    caption: "The link is down: the ask waits",
    fixture: "ask",
    route: "/asks/ask-send",
    steps: `window.__mock.dropLink(60000);`,
    wait: 200,
  },
  {
    name: "ask-shrimp",
    caption: "The shrimp answered first",
    fixture: "ask",
    route: "/asks/ask-send",
    steps: `window.__mock.shrimpAnswers("ask-send");`,
    wait: 200,
  },
  {
    name: "ask-loosen",
    caption: "The agent asks to loosen: an ordinary ask",
    fixture: "busy",
    route: "/asks/ask-archive",
  },
  { name: "shrimps", caption: "Shrimps", fixture: "two-ask", route: "/shrimps" },
  { name: "shrimp", caption: "A shrimp's page", fixture: "two", route: "/shrimps/desk" },
  { name: "forget", caption: "Forget, a sheet", fixture: "two", route: "/shrimps/sim/forget" },
  ...networkShots(),
  {
    name: "pair-scan",
    caption: "The scan: the camera explained first",
    fixture: "one",
    route: "/pair",
  },
  {
    name: "pair-code",
    caption: "The typed code, five of six",
    fixture: "one",
    route: "/pair/code",
    steps: type("48291"),
    wait: 100,
  },
  {
    name: "pair-wrong",
    caption: "A wrong code, then a new one",
    fixture: "one",
    route: "/pair/code",
    steps: type("123456"),
    wait: 300,
  },
  {
    name: "paired",
    caption: "Paired: the shrimp says goodbye",
    fixture: "one",
    route: "/pair/done/desk",
    wait: 1100,
  },
  {
    name: "paired-over",
    caption: "After the hand-over",
    fixture: "one",
    route: "/pair/done/desk",
    wait: 3600,
  },
  { name: "apps", caption: "Apps", fixture: "one", route: "/apps" },
  { name: "connections", caption: "Connections", fixture: "one", route: "/connections" },
  {
    name: "sign-in",
    caption: "The login step, a sheet",
    fixture: "one",
    route: "/connections/mail/sign-in",
  },
  {
    name: "sign-in-away",
    caption: "Signing in: open the provider, paste the address",
    fixture: "one",
    route: "/connections/mail/sign-in",
    steps: tap(".strip .key", "Sign in"),
    wait: 200,
  },
  { name: "approvals", caption: "Approvals per tool", fixture: "ask", route: "/connections/mail" },
  {
    name: "approvals-undo",
    caption: "Loosened on the phone: at once, with an undo",
    fixture: "ask",
    route: "/connections/mail",
    steps: tap('[aria-label="Archive or move"] label', "Runs"),
    wait: 700,
  },
  {
    name: "approvals-request",
    caption: "The agent's request, in place",
    fixture: "busy",
    route: "/connections/mail",
  },
  {
    name: "approvals-asks",
    caption: "The chips: what asks",
    fixture: "ask",
    route: "/connections/mail",
    steps: tap(".chip", "Asks 3"),
    wait: 100,
  },
  {
    name: "other",
    caption: "Something else, a sheet",
    fixture: "one",
    route: "/connections/other",
  },
  { name: "settings", caption: "Settings", fixture: "one", route: "/settings" },
  { name: "role", caption: "A role's model", fixture: "one", route: "/settings/assistant" },
  // Round 10, moment 8 (#270): the update on the phone.
  {
    name: "update-home",
    caption: "Home: the update, like any ask",
    fixture: "one",
    route: "/",
    steps: `window.__mock.moment("ask");`,
  },
  {
    name: "update-ask",
    caption: "The update, opened",
    fixture: "one",
    route: "/update",
    steps: `window.__mock.moment("ask");`,
  },
  {
    name: "update-later",
    caption: "After Later: still on offer, asked again tomorrow",
    fixture: "one",
    route: "/update",
    steps: `window.__mock.moment("later");`,
  },
  {
    name: "update-hub",
    caption: "Updating: the hub's own step",
    fixture: "one",
    route: "/",
    steps: `window.__mock.moment("hub");`,
  },
  {
    name: "update-restarting",
    caption: "Updating: the hub restarts (the link is away)",
    fixture: "one",
    route: "/",
    steps: `window.__mock.moment("restarting");`,
  },
  {
    name: "update-not-back",
    caption: "The hub has not come back from its restart (six minutes on)",
    fixture: "one",
    route: "/",
    steps: `window.__mock.moment("not-back");`,
  },
  {
    name: "update-updating",
    caption: "Updating: Desk counts, Bedside waits",
    fixture: "one",
    route: "/",
    steps: `window.__mock.moment("updating");`,
  },
  {
    name: "update-done",
    caption: "Done: one calm line",
    fixture: "one",
    route: "/",
    steps: `localStorage.clear(); window.__mock.moment("done");`,
  },
  {
    name: "update-waiting",
    caption: "Done but for one shrimp",
    fixture: "one",
    route: "/",
    steps: `localStorage.clear(); window.__mock.moment("waiting");`,
  },
  {
    name: "update-waiting-opened",
    caption: "Done but for one shrimp, opened",
    fixture: "one",
    route: "/update",
    steps: `window.__mock.moment("waiting");`,
  },
  {
    name: "update-went-back",
    caption: "A shrimp went back",
    fixture: "one",
    route: "/",
    steps: `localStorage.clear(); window.__mock.moment("went-back");`,
  },
  {
    name: "update-went-back-opened",
    caption: "A shrimp went back, opened: Try again",
    fixture: "one",
    route: "/update",
    steps: `window.__mock.moment("went-back");`,
  },
  {
    name: "updates",
    caption: "Settings › Updates",
    fixture: "one",
    route: "/settings/updates",
    steps: `window.__mock.moment("current");`,
  },
  {
    name: "updates-later",
    caption: "Settings › Updates after Later",
    fixture: "one",
    route: "/settings/updates",
    steps: `window.__mock.moment("later");`,
  },
  {
    name: "updates-automatic",
    caption: "Settings › Updates: automatic and pre-releases on",
    fixture: "one",
    route: "/settings/updates",
    steps: `window.__mock.moment("current"); window.__mock.updates.set({ ...window.__mock.updates.get(), settings: { ...window.__mock.updates.get().settings, automatic: true, channel: "prerelease" } });`,
  },
  {
    name: "updates-off",
    caption: "Settings › Updates: a hub that does not update itself, the check off",
    fixture: "one",
    route: "/settings/updates",
    steps: `window.__mock.moment("off"); window.__mock.updates.set({ ...window.__mock.updates.get(), settings: { ...window.__mock.updates.get().settings, check: false } });`,
  },
  {
    name: "settings-update-ready",
    caption: "Settings with an update ready",
    fixture: "one",
    route: "/settings",
    steps: `window.__mock.moment("ask");`,
  },
  {
    name: "notifications",
    caption: "Notifications: off",
    fixture: "one",
    route: "/settings/notifications",
  },
  {
    name: "notifications-on",
    caption: "Notifications: on",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "yes", on: true, preview: false });`,
  },
  {
    name: "notifications-lapsed",
    caption: "Notifications: off, the hub's key changed",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "yes", on: false, preview: false, lapsed: true });`,
  },
  {
    name: "notifications-ios-tab",
    caption: "Notifications: an iPhone's tab",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "install", on: false, preview: false });`,
  },
  {
    name: "notifications",
    caption: "Notifications: off",
    fixture: "one",
    route: "/settings/notifications",
  },
  {
    name: "notifications-on",
    caption: "Notifications: on",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "yes", on: true, preview: false });`,
  },
  {
    name: "notifications-lapsed",
    caption: "Notifications: off, the hub's key changed",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "yes", on: false, preview: false, lapsed: true });`,
  },
  {
    name: "notifications-ios-tab",
    caption: "Notifications: an iPhone's tab",
    fixture: "one",
    route: "/settings/notifications",
    steps: `window.__mock.notifications.set({ can: "install", on: false, preview: false });`,
  },
  {
    name: "secrets",
    caption: "The secret store's line",
    fixture: "one",
    route: "/settings/secrets",
  },
  {
    name: "spoken-replies",
    caption: "Spoken replies, on, in English",
    fixture: "one",
    route: "/settings/spoken-replies",
    steps: `await window.__mock.setPlayback({ enabled: true, language: "en", voice: "norman" });`,
  },
  {
    name: "cheap-headlines",
    caption: "The cheap model, its headlines below",
    fixture: "one",
    route: "/settings/cheap",
  },
  {
    name: "headlines",
    caption: "Headlines: the source and your style (#213)",
    fixture: "one",
    route: "/settings/cheap/headlines",
    steps: `await window.__mock.setHeadlines({ source: "prompt", style: "Name the kind of session first: Review, Fix, Plan or Explore." });`,
  },
  {
    name: "headlines-style",
    caption: "Headlines: typing your style",
    fixture: "one",
    route: "/settings/cheap/headlines",
    steps: `await window.__mock.setHeadlines({ source: "prompt", style: "Name the kind of session first: Review, Fix, Plan or Explore." }); document.querySelector("#headline-style").focus(); document.querySelector("#headline-style").scrollIntoView({ block: "center" });`,
  },
  {
    name: "welcome-1",
    caption: "First run, 1 of 3",
    fixture: "first-run",
    route: "/welcome/1",
    wait: 900,
  },
  {
    name: "welcome-2",
    caption: "First run, 2 of 3",
    fixture: "first-run",
    route: "/welcome/2",
    wait: 900,
  },
  {
    name: "welcome-3",
    caption: "First run, 3 of 3",
    fixture: "first-run",
    route: "/welcome/3",
    wait: 900,
  },
  {
    name: "pair-first",
    caption: "The first scan: the shrimp says the hint",
    fixture: "first-run",
    route: "/pair?first",
    wait: 900,
  },
  // Checks, not board frames: the narrowest phone and larger text.
  {
    name: "check-360-approvals",
    caption: "360 wide",
    fixture: "busy",
    route: "/connections/mail",
    width: 360,
  },
  { name: "check-360-home", caption: "360 wide", fixture: "busy", route: "/", width: 360 },
  {
    name: "check-large-home",
    caption: "Larger text (20 px)",
    fixture: "two-ask",
    route: "/",
    rootFont: 20,
  },
  {
    name: "check-sw",
    caption: "The service worker (served by a hub only)",
    fixture: "one",
    route: "/",
    steps: `const r = await Promise.race([navigator.serviceWorker?.ready, new Promise((r) => setTimeout(() => r(null), 4000))]);
      const keys = r ? await caches.keys() : [];
      const cached = [];
      for (const k of keys) for (const q of await (await caches.open(k)).keys()) cached.push(new URL(q.url).pathname);
      document.title = r ? "service worker " + new URL(r.scope).pathname + " caches " + cached.join(" ") : "no service worker";`,
  },
  {
    name: "check-large-approvals",
    caption: "Larger text (20 px)",
    fixture: "ask",
    route: "/connections/mail",
    rootFont: 20,
  },
];
