import { loadFonts } from "@openshrimp/lab/src/render/fonts.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadLink } from "@openshrimp/link";
import { App } from "./App.tsx";
import { PhoneApp } from "./boot.tsx";
import {
  FIXTURES,
  NETWORK_FLAGS,
  UPDATE_STATES,
  type Fixture,
  type UpdateFixture,
} from "./hub/fixtures.ts";
import { isSignInReturn } from "./hub/sign-in.ts";
import { MockHubClient, PLAYBACK_FLAGS } from "./hub/mock.ts";
import { browserStore } from "./phone/store.ts";
import { isInstalled, isIos } from "./phone/support.ts";
import { freezeClock, HubProvider } from "./hub/react.tsx";
import { Router } from "./nav/router.tsx";
import { applyTheme } from "./theme.ts";
import "./styles.css";

/**
 * The phone app. Served by a hub (a build) it is **the real app**: this phone's key, the owner
 * link to its hub (`boot.tsx`). With `?fixture=…`, and always in development (Vite), it runs on
 * **the mock**, which the query sets up for playtests and screenshots (`docs/agents/app.md`):
 * `fixture`, `latency`, `arrive`, `shrimp`, `expire` (seconds), `notify` (Notifications: `on`, `pages`,
 * `lapsed`, `preview`, `install`, `blocked`, `unsupported`, `hub`, comma-separated), `updates` (an
 * update moment: `current`, `ask`, `hub`, `restarting`, `updating`, `done`, `waiting`,
 * `went-back`, `off`), `playback` (spoken replies: `on`, `missing`, `none`), `networks` (with `fixture=networks`: the flags of `NETWORK_FLAGS`). Both take
 * `theme` (light | dark), `inset` (top,bottom px: the safe areas a phone would give) and
 * `freeze` (time values stand still).
 */
const q = new URLSearchParams(location.search);
const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
const secs = (k: string) => (q.has(k) ? Number(q.get(k)) * 1000 : undefined);
const fixture = (FIXTURES as readonly string[]).includes(q.get("fixture") ?? "")
  ? (q.get("fixture") as Fixture)
  : "one";

const theme = q.get("theme");
applyTheme(theme === "light" || theme === "dark" ? theme : null);
const inset = q.get("inset")?.split(",").map(Number);
if (inset?.every((n) => Number.isFinite(n))) {
  document.documentElement.style.setProperty("--safe-top", `${inset[0] ?? 0}px`);
  document.documentElement.style.setProperty("--safe-bottom", `${inset[1] ?? 0}px`);
}
if (q.has("freeze")) freezeClock(Date.now());

const onMock = q.has("fixture") || import.meta.env.DEV;

function mockApp() {
  const client = new MockHubClient({
    fixture,
    latencyMs: num("latency"),
    askArrivesAfterMs: secs("arrive"),
    shrimpAnswersAfterMs: secs("shrimp"),
    signOutAfterMs: secs("expire"),
    notifications: notifyFlags(q.get("notify")),
    playback: PLAYBACK_FLAGS.filter((f) => q.get("playback")?.split(",").includes(f)),
    networks: NETWORK_FLAGS.filter((f) => q.get("networks")?.split(",").includes(f)),
    ...((UPDATE_STATES as readonly string[]).includes(q.get("updates") ?? "")
      ? { updates: q.get("updates") as UpdateFixture }
      : {}),
  });
  // For the console and the screenshot script: client.arriveAsk("send"), shrimpAnswers(id), …
  (window as unknown as { __mock: MockHubClient }).__mock = client;
  return (
    <HubProvider client={client}>
      <Router>
        <App />
      </Router>
    </HubProvider>
  );
}

function notifyFlags(v: string | null) {
  const f = new Set((v ?? "").split(","));
  const can = (["install", "blocked", "unsupported", "hub"] as const).find((c) => f.has(c));
  return {
    on: f.has("on"),
    pages: f.has("pages"),
    preview: f.has("preview"),
    ...(f.has("lapsed") ? { lapsed: true } : {}),
    ...(can ? { can } : {}),
  };
}

function realApp() {
  return (
    <PhoneApp
      deps={{ store: browserStore(), origin: location.origin, link: loadLink }}
      ios={isIos()}
      installed={isInstalled()}
      href={location.href}
      clearJoin={() =>
        history.replaceState(history.state, "", `${location.pathname}${location.search}#/`)
      }
    />
  );
}

// The service worker caches the shell only (sw.ts); not in development, where Vite serves.
if (import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
    scope: import.meta.env.BASE_URL,
  });
// A tap on a notification while the app is open: the worker says where (a question or a sent page).
if (!onMock && !isSignInReturn(location.href, location.origin) && "serviceWorker" in navigator)
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const m = e.data as { kind?: unknown; hash?: unknown } | null;
    if (
      m?.kind === "open" &&
      typeof m.hash === "string" &&
      /^#\/((asks|sent)\/[^/]+)?$/.test(m.hash)
    ) {
      location.hash = m.hash;
      e.ports[0]?.postMessage(m.hash);
    }
  });

// Layout measures text (the shrimp's screens), so the fonts load before the first render.
await loadFonts();
createRoot(document.getElementById("root")!).render(
  <StrictMode>{onMock ? mockApp() : realApp()}</StrictMode>,
);
