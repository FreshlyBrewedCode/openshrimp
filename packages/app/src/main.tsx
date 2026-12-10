import { loadFonts } from "@openshrimp/lab/src/render/fonts.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { FIXTURES, type Fixture } from "./hub/fixtures.ts";
import { MockHubClient } from "./hub/mock.ts";
import { freezeClock, HubProvider } from "./hub/react.tsx";
import { Router } from "./nav/router.tsx";
import { applyTheme } from "./theme.ts";
import "./styles.css";

/**
 * The phone app on the mock hub (the real link is the next task). The query sets the mock up
 * for playtests and screenshots (`docs/agents/app.md`): `fixture`, `latency`, `arrive`,
 * `shrimp`, `expire` (seconds), `theme` (light | dark), `inset` (top,bottom px: the safe areas
 * a phone would give), `freeze` (time values stand still).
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

const client = new MockHubClient({
  fixture,
  latencyMs: num("latency"),
  askArrivesAfterMs: secs("arrive"),
  shrimpAnswersAfterMs: secs("shrimp"),
  signOutAfterMs: secs("expire"),
});
// For the console and the screenshot script: client.arriveAsk("send"), shrimpAnswers(id), …
(window as unknown as { __mock: MockHubClient }).__mock = client;

// The service worker caches the shell only (sw.ts); not in development, where Vite serves.
if (import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
    scope: import.meta.env.BASE_URL,
  });

// Layout measures text (the shrimp's screens), so the fonts load before the first render.
await loadFonts();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HubProvider client={client}>
      <Router>
        <App />
      </Router>
    </HubProvider>
  </StrictMode>,
);
